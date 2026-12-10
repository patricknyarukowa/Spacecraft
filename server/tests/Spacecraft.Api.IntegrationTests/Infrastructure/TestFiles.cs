using System.Buffers.Binary;
using System.IO.Compression;
using System.Net.Http.Headers;
using System.Text;
using ImageMagick;

namespace Spacecraft.Api.IntegrationTests.Infrastructure;

/// <summary>Upload payloads: valid files, and hostile ones built byte by byte.</summary>
public static class TestFiles
{
    public const string MinimalGltfJson =
        """{"asset":{"version":"2.0"},"meshes":[{"primitives":[{"attributes":{"POSITION":0}}]}],"accessors":[{"bufferView":0,"componentType":5126,"count":3,"type":"VEC3"}],"bufferViews":[{"buffer":0,"byteLength":36}],"buffers":[{"byteLength":36}]}""";

    public static byte[] Glb(string json = MinimalGltfJson, int binBytes = 36)
    {
        var jsonBytes = Pad(Encoding.UTF8.GetBytes(json), (byte)' ');
        var bin = Pad(new byte[binBytes], 0);
        using var stream = new MemoryStream();
        Write(stream, 0x46546C67);
        Write(stream, 2);
        Write(stream, (uint)(12 + 8 + jsonBytes.Length + 8 + bin.Length));
        Write(stream, (uint)jsonBytes.Length);
        Write(stream, 0x4E4F534A);
        stream.Write(jsonBytes);
        Write(stream, (uint)bin.Length);
        Write(stream, 0x004E4942);
        stream.Write(bin);
        return stream.ToArray();
    }

    /// <summary>
    /// A real JPEG with EXIF GPS metadata and a comment (a camera photo of someone's home), for metadata-stripping
    /// tests. Built from a hand-made PNG because the API's ImageMagick policy (process-wide) denies canvas coders.
    /// </summary>
    public static byte[] JpegWithGps(int width = 800, int height = 600)
    {
        using var image = new MagickImage(Png(width, height), new MagickReadSettings { Format = MagickFormat.Png });
        var exif = new ExifProfile();
        exif.SetValue(ExifTag.GPSLatitudeRef, "S");
        exif.SetValue(ExifTag.GPSLatitude, [new Rational(33, 1), new Rational(55, 1), new Rational(0, 1)]);
        exif.SetValue(ExifTag.Make, "TestCam");
        image.SetProfile(exif);
        image.Comment = "secret comment";
        return image.ToByteArray(MagickFormat.Jpeg);
    }

    /// <summary>A solid-colour 8-bit RGB PNG, written by hand (no ImageMagick needed).</summary>
    public static byte[] Png(int width = 300, int height = 200)
    {
        using var stream = new MemoryStream();
        stream.Write([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
        var ihdr = new byte[13];
        BinaryPrimitives.WriteUInt32BigEndian(ihdr, (uint)width);
        BinaryPrimitives.WriteUInt32BigEndian(ihdr.AsSpan(4), (uint)height);
        ihdr[8] = 8;
        ihdr[9] = 2;
        WriteChunk(stream, "IHDR", ihdr);
        var row = new byte[1 + (width * 3)];
        for (var x = 0; x < width; x++)
        {
            row[1 + (x * 3)] = 0xC4;
            row[2 + (x * 3)] = 0x6F;
            row[3 + (x * 3)] = 0x4E;
        }

        using (var compressed = new MemoryStream())
        {
            using (var z = new ZLibStream(compressed, CompressionLevel.Fastest, leaveOpen: true))
            {
                for (var y = 0; y < height; y++)
                {
                    z.Write(row);
                }
            }

            WriteChunk(stream, "IDAT", compressed.ToArray());
        }

        WriteChunk(stream, "IEND", []);
        return stream.ToArray();
    }

    /// <summary>
    /// A "room photo" for the fake vision (PLAN section 15.8): a checkerboard of the colour and a darker shade, so it is
    /// sharp, with that dominant colour (red, green, blue or yellow choose what is "found"). <paramref name="sharp"/> false
    /// gives a flat, blurry-looking photo.
    /// </summary>
    public static byte[] RoomPhoto(byte r, byte g, byte b, int width = 1600, int height = 1200, bool sharp = true)
    {
        using var stream = new MemoryStream();
        stream.Write([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
        var ihdr = new byte[13];
        BinaryPrimitives.WriteUInt32BigEndian(ihdr, (uint)width);
        BinaryPrimitives.WriteUInt32BigEndian(ihdr.AsSpan(4), (uint)height);
        ihdr[8] = 8;
        ihdr[9] = 2;
        WriteChunk(stream, "IHDR", ihdr);
        const int cell = 48;
        using (var compressed = new MemoryStream())
        {
            using (var z = new ZLibStream(compressed, CompressionLevel.Fastest, leaveOpen: true))
            {
                var row = new byte[1 + (width * 3)];
                for (var y = 0; y < height; y++)
                {
                    for (var x = 0; x < width; x++)
                    {
                        var shade = sharp && ((x / cell) + (y / cell)) % 2 == 1 ? 0.55 : 1.0;
                        row[1 + (x * 3)] = (byte)(r * shade);
                        row[2 + (x * 3)] = (byte)(g * shade);
                        row[3 + (x * 3)] = (byte)(b * shade);
                    }

                    z.Write(row);
                }
            }

            WriteChunk(stream, "IDAT", compressed.ToArray());
        }

        WriteChunk(stream, "IEND", []);
        return stream.ToArray();
    }

    /// <summary>
    /// A tiny PNG whose header claims <paramref name="side"/>² pixels (default 900 MP): a decompression bomb. Must be refused from
    /// the header alone, before any pixels are allocated.
    /// </summary>
    public static byte[] PngBomb(uint side = 30_000)
    {
        using var stream = new MemoryStream();
        stream.Write([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
        var ihdr = new byte[13];
        BinaryPrimitives.WriteUInt32BigEndian(ihdr, side);
        BinaryPrimitives.WriteUInt32BigEndian(ihdr.AsSpan(4), side);
        ihdr[8] = 8; // bit depth
        ihdr[9] = 2; // RGB
        WriteChunk(stream, "IHDR", ihdr);
        using (var compressed = new MemoryStream())
        {
            using (var z = new ZLibStream(compressed, CompressionLevel.SmallestSize, leaveOpen: true))
            {
                z.Write(new byte[1024]);
            }

            WriteChunk(stream, "IDAT", compressed.ToArray());
        }

        WriteChunk(stream, "IEND", []);
        return stream.ToArray();
    }

    public static byte[] Svg() => Encoding.UTF8.GetBytes("""<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><image href="file:///etc/passwd"/></svg>""");

    /// <summary>An ImageMagick MVG script (ImageTragick-style), disguised with an image extension.</summary>
    public static byte[] Mvg() => Encoding.UTF8.GetBytes("push graphic-context\nviewbox 0 0 640 480\nfill 'url(https://example.com/x.jpg\"|ls \"-la)'\npop graphic-context\n");

    /// <summary>Starts like a JPEG but is garbage after the magic bytes.</summary>
    /// <summary>
    /// A 640x480 HEIC with made-up GPS EXIF and the camera make "Spacecraft test fixture", drawn by
    /// scripts/fixtures/make-heic-fixture.py (Magick.NET can decode HEIC but not encode it).
    /// </summary>
    public static byte[] Heic() => File.ReadAllBytes(Path.Combine(AppContext.BaseDirectory, "Fixtures", "room.heic"));

    public static byte[] TruncatedJpeg() => [0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, (byte)'J', (byte)'F', (byte)'I', (byte)'F', 0, 1, 2, 3];

    public static MultipartFormDataContent Form(byte[] content, string fileName = "upload.bin", string contentType = "application/octet-stream")
    {
        var form = new MultipartFormDataContent();
        var file = new ByteArrayContent(content);
        file.Headers.ContentType = new MediaTypeHeaderValue(contentType);
        form.Add(file, "file", fileName);
        return form;
    }

    private static void WriteChunk(Stream stream, string type, byte[] data)
    {
        Span<byte> length = stackalloc byte[4];
        BinaryPrimitives.WriteUInt32BigEndian(length, (uint)data.Length);
        stream.Write(length);
        var typeBytes = Encoding.ASCII.GetBytes(type);
        stream.Write(typeBytes);
        stream.Write(data);
        var crc = Crc32([.. typeBytes, .. data]);
        Span<byte> crcBytes = stackalloc byte[4];
        BinaryPrimitives.WriteUInt32BigEndian(crcBytes, crc);
        stream.Write(crcBytes);
    }

    /// <summary>PNG chunk CRC (ISO 3309), so the bomb is a well-formed file and only its dimensions are hostile.</summary>
    private static uint Crc32(byte[] data)
    {
        var crc = 0xFFFFFFFFu;
        foreach (var b in data)
        {
            crc ^= b;
            for (var k = 0; k < 8; k++)
            {
                crc = (crc & 1) != 0 ? 0xEDB88320u ^ (crc >> 1) : crc >> 1;
            }
        }

        return ~crc;
    }

    private static byte[] Pad(byte[] data, byte filler)
    {
        var padded = new byte[(data.Length + 3) / 4 * 4];
        Array.Fill(padded, filler);
        data.CopyTo(padded, 0);
        return padded;
    }

    private static void Write(Stream stream, uint value)
    {
        Span<byte> buffer = stackalloc byte[4];
        BinaryPrimitives.WriteUInt32LittleEndian(buffer, value);
        stream.Write(buffer);
    }
}
