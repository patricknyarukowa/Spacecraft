using System.Security.Cryptography;
using ImageMagick;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Application.Common;
using Spacecraft.Infrastructure.Configuration;
using Spacecraft.Infrastructure.Imaging;
using Spacecraft.Infrastructure.Storage;
using ImageProfile = Spacecraft.Application.Common.ImageProfile;

namespace Spacecraft.Api.IntegrationTests.Storage;

public sealed class MutableTimeProvider(DateTimeOffset now) : TimeProvider
{
    public DateTimeOffset Now { get; set; } = now;

    public override DateTimeOffset GetUtcNow() => Now;
}

public sealed class ImageProcessorTests : IDisposable
{
    private readonly MagickImageProcessor _processor = new(NullLogger<MagickImageProcessor>.Instance);
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    [Fact]
    public async Task Photos_are_re_encoded_to_webp_with_all_metadata_stripped()
    {
        var result = await Process(TestFiles.JpegWithGps(), ImageProfile.Photo);

        result.IsSuccess.Should().BeTrue();
        ImageSniffer.Sniff(result.Value.Main).Should().Be(SniffedImageType.WebP);
        result.Value.DetectedFormat.Should().Be("jpeg");
        result.Value.Thumbnail.Should().NotBeNull();
        using var output = new MagickImage(result.Value.Main);
        output.GetExifProfile().Should().BeNull();
        output.GetXmpProfile().Should().BeNull();
        output.Comment.Should().BeNullOrEmpty();
        result.Value.MainSha256.Should().Be(Convert.ToHexStringLower(SHA256.HashData(result.Value.Main)));
    }

    [Fact]
    public async Task Thumbnails_are_scaled_down_to_the_long_edge()
    {
        var result = await Process(TestFiles.Png(2000, 1000), ImageProfile.Thumbnail);

        result.Value.Width.Should().Be(MagickImageProcessor.ThumbnailLongEdge);
        result.Value.Height.Should().Be(MagickImageProcessor.ThumbnailLongEdge / 2);
        result.Value.Thumbnail.Should().BeNull();
    }

    [Fact]
    public async Task Small_images_are_not_upscaled() =>
        (await Process(TestFiles.Png(300, 200), ImageProfile.Thumbnail)).Value.Width.Should().Be(300);

    [Fact]
    public async Task Decompression_bombs_within_the_side_limit_are_refused_by_the_megapixel_check()
    {
        // 10,000 x 10,000 = 100 MP: each side is allowed, the area is not. Refused from the header alone.
        var result = await Process(TestFiles.PngBomb(10_000), ImageProfile.Photo);

        result.Error!.Code.Should().Be(UploadErrors.DimensionsTooLarge, result.Error.Code + ": " + result.Error.Message);
    }

    [Fact]
    public async Task Decompression_bombs_beyond_the_policy_limits_are_refused_by_the_decoder()
    {
        // 30,000 px sides exceed policy.xml; libpng rejects the header before any pixels are allocated.
        var result = await Process(TestFiles.PngBomb(30_000), ImageProfile.Photo);

        result.IsSuccess.Should().BeFalse();
        result.Error!.Code.Should().BeOneOf(UploadErrors.DimensionsTooLarge, UploadErrors.Corrupt);
    }

    [Theory]
    [MemberData(nameof(Hostile))]
    public async Task Non_image_formats_are_refused_by_magic_bytes(string name, byte[] content)
    {
        var result = await Process(content, ImageProfile.Thumbnail);

        result.IsSuccess.Should().BeFalse(name);
        result.Error!.Code.Should().Be(UploadErrors.UnsupportedType);
    }

    public static TheoryData<string, byte[]> Hostile() => new()
    {
        { "svg", TestFiles.Svg() },
        { "mvg", TestFiles.Mvg() },
        { "glb", TestFiles.Glb() },
        { "html", "<html><script>alert(1)</script></html>"u8.ToArray() },
        { "gif", "GIF89a\u0001\u0000\u0001\u0000"u8.ToArray() },
    };

    [Fact]
    public async Task Corrupt_files_with_valid_magic_are_refused() =>
        (await Process(TestFiles.TruncatedJpeg(), ImageProfile.Thumbnail)).Error!.Code.Should().Be(UploadErrors.Corrupt);

    [Fact]
    public async Task Empty_and_oversized_inputs_are_refused()
    {
        (await Process([], ImageProfile.Thumbnail)).Error!.Code.Should().Be(UploadErrors.Empty);
        (await Process(new byte[MagickImageProcessor.MaxInputBytes + 1], ImageProfile.Thumbnail)).Error!.Code.Should().Be(UploadErrors.TooLarge);
    }

    [Fact]
    public void The_security_policy_denies_dangerous_coders()
    {
        // The policy is applied when the processor first initialises ImageMagick (constructor above).
        var formats = MagickNET.SupportedFormats.ToDictionary(f => f.Format);

        foreach (var format in new[] { MagickFormat.Svg, MagickFormat.Mvg, MagickFormat.Msl, MagickFormat.Pdf, MagickFormat.Ps, MagickFormat.Text })
        {
            if (formats.TryGetValue(format, out var info))
            {
                (info.SupportsReading && info.SupportsWriting).Should().BeFalse($"{format} must be denied by policy.xml");
            }
        }

        FluentActions.Invoking(() => new MagickImage(TestFiles.Svg(), new MagickReadSettings { Format = MagickFormat.Svg }))
            .Should().Throw<MagickException>();
    }

    public void Dispose() => _processor.Dispose();

    private async Task<Result<ProcessedImage>> Process(byte[] content, ImageProfile profile)
    {
        await using var stream = new MemoryStream(content);
        return await _processor.ProcessAsync(stream, profile, _ct);
    }
}

public sealed class LocalStorageAndSignerTests : IDisposable
{
    private static readonly DateTimeOffset Start = new(2026, 12, 1, 12, 0, 0, TimeSpan.Zero);

    private readonly string _root = Path.Combine(Path.GetTempPath(), "sc-storage-test-" + Guid.NewGuid().ToString("N"));
    private readonly MutableTimeProvider _time = new(Start);
    private readonly LocalFileStorage _storage;
    private readonly MediaUrlSigner _signer;
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    public LocalStorageAndSignerTests()
    {
        var settings = Options.Create(new StorageSettings
        {
            Provider = StorageProvider.Local,
            LocalRoot = _root,
            MediaSigningKey = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)),
        });
        _signer = new MediaUrlSigner(settings, _time);
        _storage = new LocalFileStorage(settings, new TestHostEnvironment(), _signer);
    }

    [Fact]
    public async Task Files_round_trip_and_delete_idempotently()
    {
        await Put("users/u1/photos/a.webp", "hello");

        await using (var file = await _storage.OpenReadAsync("users/u1/photos/a.webp", _ct))
        {
            file!.ContentType.Should().Be("image/webp");
            new StreamReader(file.Content).ReadToEnd().Should().Be("hello");
        }

        await _storage.DeleteAsync("users/u1/photos/a.webp", _ct);
        await _storage.DeleteAsync("users/u1/photos/a.webp", _ct);
        (await _storage.OpenReadAsync("users/u1/photos/a.webp", _ct)).Should().BeNull();
    }

    [Fact]
    public async Task Prefix_delete_removes_only_that_user()
    {
        await Put("users/u1/a.webp", "1");
        await Put("users/u1/photos/b.webp", "2");
        await Put("users/u10/c.webp", "3");

        (await _storage.DeletePrefixAsync("users/u1/", _ct)).Should().Be(2);
        (await _storage.OpenReadAsync("users/u10/c.webp", _ct)).Should().NotBeNull().And.Subject.As<StoredFile>().Dispose();
    }

    [Theory]
    [InlineData("../outside.txt")]
    [InlineData("users/../../outside.txt")]
    [InlineData("/etc/passwd")]
    [InlineData("C:/Windows/win.ini")]
    [InlineData("users\\..\\x")]
    public async Task Keys_can_never_leave_the_root(string key)
    {
        await FluentActions.Awaiting(() => _storage.PutAsync(key, new MemoryStream([1]), "x", _ct)).Should().ThrowAsync<ArgumentException>();
        await FluentActions.Awaiting(() => _storage.OpenReadAsync(key, _ct)).Should().ThrowAsync<ArgumentException>();
        File.Exists(Path.Combine(Path.GetDirectoryName(_root)!, "outside.txt")).Should().BeFalse();
    }

    [Fact]
    public void Signed_urls_verify_until_they_expire()
    {
        var url = _signer.CreateUrl("users/u1/a.webp", TimeSpan.FromMinutes(5));
        var (exp, sig) = Query(url);

        _signer.Verify("users/u1/a.webp", exp, sig).Should().BeTrue();
        _time.Now = Start.AddMinutes(5).AddSeconds(1);
        _signer.Verify("users/u1/a.webp", exp, sig).Should().BeFalse();
    }

    [Fact]
    public void Tampering_with_key_expiry_or_signature_fails()
    {
        var (exp, sig) = Query(_signer.CreateUrl("users/u1/a.webp", TimeSpan.FromMinutes(5)));

        _signer.Verify("users/u2/a.webp", exp, sig).Should().BeFalse();
        _signer.Verify("users/u1/a.webp", (long.Parse(exp, System.Globalization.CultureInfo.InvariantCulture) + 60).ToString(System.Globalization.CultureInfo.InvariantCulture), sig).Should().BeFalse();
        _signer.Verify("users/u1/a.webp", exp, sig[..^2] + (sig[^2] == 'A' ? "BB" : "AA")).Should().BeFalse();
        _signer.Verify("users/u1/a.webp", exp, null).Should().BeFalse();
        _signer.Verify("users/u1/a.webp", "-1", sig).Should().BeFalse();
        _signer.Verify("users/u1/a.webp", " " + exp, sig).Should().BeFalse();
    }

    [Fact]
    public void Lifetimes_are_capped_and_far_future_expiries_are_refused()
    {
        var (exp, _) = Query(_signer.CreateUrl("users/u1/a.webp", TimeSpan.FromDays(30)));
        long.Parse(exp, System.Globalization.CultureInfo.InvariantCulture).Should().Be(Start.Add(MediaUrlSigner.MaxLifetime).ToUnixTimeSeconds());

        // A signature for a valid key but an expiry beyond the cap (e.g. made with a leaked key) is refused anyway.
        _signer.Verify("users/u1/a.webp", Start.AddDays(2).ToUnixTimeSeconds().ToString(System.Globalization.CultureInfo.InvariantCulture), "x").Should().BeFalse();
    }

    [Fact]
    public void A_different_key_cannot_verify()
    {
        var other = new MediaUrlSigner(Options.Create(new StorageSettings { MediaSigningKey = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)) }), _time);
        var (exp, sig) = Query(other.CreateUrl("users/u1/a.webp", TimeSpan.FromMinutes(5)));

        _signer.Verify("users/u1/a.webp", exp, sig).Should().BeFalse();
    }

    public void Dispose()
    {
        if (Directory.Exists(_root))
        {
            Directory.Delete(_root, recursive: true);
        }
    }

    private async Task Put(string key, string text) =>
        await _storage.PutAsync(key, new MemoryStream(System.Text.Encoding.UTF8.GetBytes(text)), "x", _ct);

    private static (string Exp, string Sig) Query(string url)
    {
        var query = Microsoft.AspNetCore.WebUtilities.QueryHelpers.ParseQuery(new Uri("https://x" + url).Query);
        return (query["exp"]!, query["sig"]!);
    }

    private sealed class TestHostEnvironment : IHostEnvironment
    {
        public string EnvironmentName { get; set; } = "Testing";

        public string ApplicationName { get; set; } = "tests";

        public string ContentRootPath { get; set; } = Path.GetTempPath();

        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
    }
}
