using System.Buffers.Binary;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Spacecraft.Infrastructure.Reconstructions.Vision;

/// <summary>
/// <c>models/manifest.json</c> (ADR-113), embedded in this assembly at build time so the hashes travel with the code: a
/// replaced model folder can't vouch for itself.
/// </summary>
public sealed record ModelManifest(ModelSource Model, IReadOnlyList<string> Labels, IReadOnlyDictionary<string, ModelFile> Files)
{
    public const string ModelFileName = "owlv2.onnx";
    public const string QueriesFileName = "owlv2-queries.npy";

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public static ModelManifest LoadEmbedded()
    {
        using var stream = typeof(ModelManifest).Assembly.GetManifestResourceStream("Spacecraft.ModelManifest")
            ?? throw new InvalidOperationException("The model manifest is not embedded in the build.");
        var manifest = JsonSerializer.Deserialize<ModelManifest>(stream, Json) ?? throw new InvalidOperationException("The model manifest is empty.");
        if (!manifest.Files.ContainsKey(ModelFileName) || !manifest.Files.ContainsKey(QueriesFileName) || manifest.Model.InputSize is < 64 or > 2048)
        {
            throw new InvalidOperationException("The model manifest does not describe the detection model.");
        }

        return manifest;
    }

    /// <summary>
    /// Reads a listed file from <paramref name="folder"/> and checks its size and SHA-256. Returns null and a reason
    /// when it is missing or different. The bytes returned are the bytes hashed, so nothing can change in between.
    /// </summary>
    public byte[]? ReadVerified(string folder, string name, out string? problem)
    {
        ArgumentNullException.ThrowIfNull(folder);
        var expected = Files[name];
        var path = Path.Combine(folder, name);
        var info = new FileInfo(path);
        if (!info.Exists)
        {
            problem = $"{name} is missing";
            return null;
        }

        if (info.Length != expected.Bytes)
        {
            problem = $"{name} has the wrong size";
            return null;
        }

        var bytes = File.ReadAllBytes(path);
        if (!string.Equals(Convert.ToHexStringLower(SHA256.HashData(bytes)), expected.Sha256, StringComparison.Ordinal))
        {
            problem = $"{name} does not match its SHA-256";
            return null;
        }

        problem = null;
        return bytes;
    }
}

public sealed record ModelSource(string Repo, string Revision, string Licence, int InputSize);

public sealed record ModelFile(string Sha256, long Bytes);

/// <summary>Reads the float32 arrays numpy writes (<c>.npy</c> format version 1 or 2, little-endian, C order).</summary>
public static partial class NpyReader
{
    public static (float[] Data, int[] Shape) ReadFloat32(byte[] npy)
    {
        ArgumentNullException.ThrowIfNull(npy);
        if (npy.Length < 12 || npy[0] != 0x93 || Encoding.ASCII.GetString(npy, 1, 5) != "NUMPY")
        {
            throw new InvalidDataException("Not a .npy file.");
        }

        int headerLength;
        int offset;
        switch (npy[6])
        {
            case 1:
                headerLength = BinaryPrimitives.ReadUInt16LittleEndian(npy.AsSpan(8, 2));
                offset = 10;
                break;
            case 2:
                headerLength = checked((int)BinaryPrimitives.ReadUInt32LittleEndian(npy.AsSpan(8, 4)));
                offset = 12;
                break;
            default:
                throw new InvalidDataException("Unsupported .npy version.");
        }

        var header = Encoding.ASCII.GetString(npy, offset, headerLength);
        if (!header.Contains("'descr': '<f4'", StringComparison.Ordinal) || !header.Contains("'fortran_order': False", StringComparison.Ordinal))
        {
            throw new InvalidDataException("Expected little-endian float32 in C order.");
        }

        var shapeText = Shape().Match(header);
        if (!shapeText.Success)
        {
            throw new InvalidDataException("The .npy header has no shape.");
        }

        var shape = shapeText.Groups[1].Value.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(v => int.Parse(v, NumberStyles.None, CultureInfo.InvariantCulture)).ToArray();
        var count = shape.Aggregate(1L, (a, b) => a * b);
        var start = offset + headerLength;
        if (count * 4 != npy.Length - start)
        {
            throw new InvalidDataException("The .npy data length doesn't match its shape.");
        }

        var data = new float[count];
        for (var i = 0; i < data.Length; i++)
        {
            data[i] = BinaryPrimitives.ReadSingleLittleEndian(npy.AsSpan(start + (i * 4), 4));
        }

        return (data, shape);
    }

    [GeneratedRegex(@"'shape': \(([0-9, ]*)\)", RegexOptions.CultureInvariant)]
    private static partial Regex Shape();
}
