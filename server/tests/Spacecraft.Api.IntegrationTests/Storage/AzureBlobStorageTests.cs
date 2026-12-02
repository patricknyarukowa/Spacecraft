using System.Net;
using Microsoft.Extensions.Options;
using Spacecraft.Infrastructure.Configuration;
using Spacecraft.Infrastructure.Storage;
using Testcontainers.Azurite;

namespace Spacecraft.Api.IntegrationTests.Storage;

/// <summary>The production storage provider against Azurite (the official emulator), so it is not first exercised in Azure.</summary>
public sealed class AzuriteFixture : IAsyncLifetime
{
    // Keep in step with docker-compose.yml; the SDK can be newer than the emulator, hence --skipApiVersionCheck.
    private readonly AzuriteContainer _container = new AzuriteBuilder("mcr.microsoft.com/azure-storage/azurite:3.38.0")
        .WithCommand("--skipApiVersionCheck")
        .Build();

    public string ConnectionString => _container.GetConnectionString();

    public async ValueTask InitializeAsync() => await _container.StartAsync();

    public async ValueTask DisposeAsync() => await _container.DisposeAsync();
}

public sealed class AzureBlobStorageTests(AzuriteFixture azurite) : IClassFixture<AzuriteFixture>, IDisposable
{
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;
    private readonly AzureBlobFileStorage _storage = new(
        Options.Create(new StorageSettings { Provider = StorageProvider.Azure, AzureConnectionString = azurite.ConnectionString }),
        TimeProvider.System);

    [Fact]
    public async Task Blobs_round_trip_with_their_content_type()
    {
        var key = $"users/{Guid.NewGuid():D}/photos/a.webp";
        await _storage.PutAsync(key, new MemoryStream([1, 2, 3]), "image/webp", _ct);

        await using var file = await _storage.OpenReadAsync(key, _ct);

        file!.ContentType.Should().Be("image/webp");
        file.Length.Should().Be(3);
        (await _storage.OpenReadAsync($"users/{Guid.NewGuid():D}/missing.webp", _ct)).Should().BeNull();
    }

    [Fact]
    public async Task Public_and_private_keys_live_in_separate_containers()
    {
        var id = Guid.NewGuid();
        await _storage.PutAsync($"catalogue/{id:D}/thumb-a.webp", new MemoryStream([1]), "image/webp", _ct);

        var url = await _storage.GetReadUrlAsync($"catalogue/{id:D}/thumb-a.webp", TimeSpan.FromMinutes(5), _ct);

        new Uri(url).AbsolutePath.Should().Contain("/catalogue/catalogue/");
    }

    [Fact]
    public async Task Delete_is_idempotent_and_prefix_delete_is_scoped_to_one_user()
    {
        var user = Guid.NewGuid();
        var neighbour = $"users/{user:D}0/x.webp"; // shares the textual prefix without the trailing slash
        await _storage.PutAsync($"users/{user:D}/a.webp", new MemoryStream([1]), "image/webp", _ct);
        await _storage.PutAsync($"users/{user:D}/photos/b.webp", new MemoryStream([1]), "image/webp", _ct);
        await _storage.PutAsync(neighbour, new MemoryStream([1]), "image/webp", _ct);

        (await _storage.DeletePrefixAsync($"users/{user:D}/", _ct)).Should().Be(2);
        await _storage.DeleteAsync($"users/{user:D}/a.webp", _ct);

        await using var survivor = await _storage.OpenReadAsync(neighbour, _ct);
        survivor.Should().NotBeNull();
    }

    [Fact]
    public async Task Read_urls_are_read_only_short_lived_and_pin_the_content_type()
    {
        var key = $"users/{Guid.NewGuid():D}/photos/a.webp";
        await _storage.PutAsync(key, new MemoryStream([9, 9]), "text/html", _ct); // even if stored with a bad type

        var url = await _storage.GetReadUrlAsync(key, TimeSpan.FromDays(7), _ct);
        var query = Microsoft.AspNetCore.WebUtilities.QueryHelpers.ParseQuery(new Uri(url).Query);

        query["sp"].ToString().Should().Be("r");
        DateTimeOffset.Parse(query["se"]!, System.Globalization.CultureInfo.InvariantCulture)
            .Should().BeOnOrBefore(DateTimeOffset.UtcNow.Add(MediaUrlSigner.MaxLifetime).AddMinutes(1));
        using var http = new HttpClient();
        using var response = await http.GetAsync(url, _ct);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Content.Headers.ContentType!.MediaType.Should().Be("image/webp");

        using var write = await http.PutAsync(url, new ByteArrayContent([1]), _ct);
        write.IsSuccessStatusCode.Should().BeFalse();
    }

    [Fact]
    public async Task Invalid_keys_never_reach_the_service()
    {
        await FluentActions.Awaiting(() => _storage.PutAsync("../x", new MemoryStream([1]), "x", _ct)).Should().ThrowAsync<ArgumentException>();
        await FluentActions.Awaiting(() => _storage.DeletePrefixAsync("users", _ct)).Should().ThrowAsync<ArgumentException>();
    }

    public void Dispose() => _storage.Dispose();
}
