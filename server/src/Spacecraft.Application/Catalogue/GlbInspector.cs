using System.Buffers.Binary;
using System.Text.Json;
using Spacecraft.Application.Common;

namespace Spacecraft.Application.Catalogue;

/// <summary>
/// Strict validation of binary glTF 2.0 uploads (PLAN section 4.5). A GLB that passes is self-contained: no external
/// or <c>data:</c> URIs, only allow-listed extensions, and every buffer view inside the embedded binary chunk.
/// The model is never executed or rendered on the server; this only proves the container is well formed so a client
/// loader never fetches anything from elsewhere.
/// </summary>
public sealed class GlbInspector : IGlbInspector
{
    public const int MaxBytes = 25 * 1024 * 1024;
    public const int MaxJsonChunkBytes = 4 * 1024 * 1024;
    public const int MaxJsonDepth = 64;
    public const int MaxMeshes = 1_000;
    public const int MaxNodes = 10_000;
    public const int MaxAccessors = 20_000;

    private const uint Magic = 0x46546C67; // "glTF"
    private const uint JsonChunk = 0x4E4F534A; // "JSON"
    private const uint BinChunk = 0x004E4942; // "BIN\0"
    private const int HeaderBytes = 12;
    private const int ChunkHeaderBytes = 8;

    /// <summary>Extensions a GLB may use (PLAN section 4.5). <c>KHR_materials_*</c> is matched by prefix.</summary>
    public static readonly IReadOnlySet<string> AllowedExtensions = new HashSet<string>(StringComparer.Ordinal)
    {
        "KHR_draco_mesh_compression",
        "KHR_texture_basisu",
        "KHR_mesh_quantization",
        "EXT_meshopt_compression",
        "KHR_texture_transform",
        "EXT_texture_webp",
    };

    public static readonly IReadOnlySet<string> AllowedImageTypes = new HashSet<string>(StringComparer.Ordinal)
    {
        "image/png", "image/jpeg", "image/webp", "image/ktx2",
    };

    public Result<GlbSummary> Inspect(ReadOnlySpan<byte> glb)
    {
        if (glb.Length < HeaderBytes + ChunkHeaderBytes)
        {
            return Invalid("The file is not a GLB model.");
        }

        if (glb.Length > MaxBytes)
        {
            return Invalid($"Models are limited to {MaxBytes / (1024 * 1024)} MB.", UploadErrors.TooLarge);
        }

        var magic = BinaryPrimitives.ReadUInt32LittleEndian(glb);
        var version = BinaryPrimitives.ReadUInt32LittleEndian(glb[4..]);
        var declaredLength = BinaryPrimitives.ReadUInt32LittleEndian(glb[8..]);
        if (magic != Magic)
        {
            return Invalid("The file is not a GLB model.", UploadErrors.UnsupportedType);
        }

        if (version != 2)
        {
            return Invalid("Only glTF 2.0 models are supported.");
        }

        if (declaredLength != glb.Length)
        {
            return Invalid("The model's declared length does not match the file.");
        }

        // Chunk 0 must be JSON.
        var jsonLength = BinaryPrimitives.ReadUInt32LittleEndian(glb[HeaderBytes..]);
        var jsonType = BinaryPrimitives.ReadUInt32LittleEndian(glb[(HeaderBytes + 4)..]);
        if (jsonType != JsonChunk || jsonLength == 0 || jsonLength > MaxJsonChunkBytes || jsonLength % 4 != 0
            || HeaderBytes + ChunkHeaderBytes + (long)jsonLength > glb.Length)
        {
            return Invalid("The model's JSON chunk is missing or malformed.");
        }

        var jsonStart = HeaderBytes + ChunkHeaderBytes;
        var json = glb.Slice(jsonStart, (int)jsonLength);
        var offset = jsonStart + (int)jsonLength;

        // An optional BIN chunk, then nothing else.
        long binLength = 0;
        if (offset < glb.Length)
        {
            if (glb.Length - offset < ChunkHeaderBytes)
            {
                return Invalid("The model has trailing bytes.");
            }

            binLength = BinaryPrimitives.ReadUInt32LittleEndian(glb[offset..]);
            var binType = BinaryPrimitives.ReadUInt32LittleEndian(glb[(offset + 4)..]);
            if (binType != BinChunk || binLength % 4 != 0 || offset + ChunkHeaderBytes + binLength != glb.Length)
            {
                return Invalid("The model has unexpected or malformed chunks.");
            }
        }

        try
        {
            using var document = JsonDocument.Parse(json.ToArray(), new JsonDocumentOptions
            {
                MaxDepth = MaxJsonDepth,
                AllowTrailingCommas = false,
                CommentHandling = JsonCommentHandling.Disallow,
            });
            return InspectJson(document.RootElement, (int)version, declaredLength, binLength);
        }
        catch (JsonException)
        {
            return Invalid("The model's JSON is not valid.");
        }
    }

    private static Result<GlbSummary> InspectJson(JsonElement root, int version, long declaredLength, long binLength)
    {
        if (root.ValueKind != JsonValueKind.Object)
        {
            return Invalid("The model's JSON is not valid.");
        }

        if (!root.TryGetProperty("asset", out var asset) || asset.ValueKind != JsonValueKind.Object
            || !asset.TryGetProperty("version", out var assetVersion) || assetVersion.ValueKind != JsonValueKind.String
            || !(assetVersion.GetString() ?? string.Empty).StartsWith("2.", StringComparison.Ordinal))
        {
            return Invalid("The model does not declare glTF version 2.");
        }

        if (ContainsUri(root))
        {
            return Invalid("Models must be self-contained: external and data: URIs are not allowed.");
        }

        var extensions = new List<string>();
        foreach (var listName in new[] { "extensionsUsed", "extensionsRequired" })
        {
            if (!root.TryGetProperty(listName, out var list))
            {
                continue;
            }

            if (list.ValueKind != JsonValueKind.Array)
            {
                return Invalid("The model's extension list is malformed.");
            }

            foreach (var item in list.EnumerateArray())
            {
                var name = item.ValueKind == JsonValueKind.String ? item.GetString() ?? string.Empty : string.Empty;
                if (!IsAllowedExtension(name))
                {
                    return Invalid($"The model uses an extension that is not allowed ({Truncate(name)}).");
                }

                if (!extensions.Contains(name, StringComparer.Ordinal))
                {
                    extensions.Add(name);
                }
            }
        }

        var meshes = Count(root, "meshes");
        if (meshes < 1 || meshes > MaxMeshes || Count(root, "nodes") > MaxNodes || Count(root, "accessors") > MaxAccessors)
        {
            return Invalid("The model has no meshes, or more meshes, nodes or accessors than allowed.");
        }

        if (root.TryGetProperty("images", out var images) && images.ValueKind == JsonValueKind.Array)
        {
            foreach (var image in images.EnumerateArray())
            {
                if (image.ValueKind != JsonValueKind.Object || !image.TryGetProperty("bufferView", out _)
                    || !image.TryGetProperty("mimeType", out var mime) || mime.ValueKind != JsonValueKind.String
                    || !AllowedImageTypes.Contains(mime.GetString() ?? string.Empty))
                {
                    return Invalid("Embedded textures must be PNG, JPEG, WebP or KTX2 stored inside the model.");
                }
            }
        }

        var bufferError = CheckBuffers(root, binLength);
        return bufferError is not null
            ? Invalid(bufferError)
            : Result.Success(new GlbSummary(version, declaredLength, meshes, Count(root, "materials"), extensions));
    }

    /// <summary>Buffer 0 is the BIN chunk and is the only buffer allowed; every view must lie inside it.</summary>
    private static string? CheckBuffers(JsonElement root, long binLength)
    {
        long bufferLength = 0;
        var bufferCount = 0;
        if (root.TryGetProperty("buffers", out var buffers))
        {
            if (buffers.ValueKind != JsonValueKind.Array)
            {
                return "The model's buffers are malformed.";
            }

            bufferCount = buffers.GetArrayLength();
            if (bufferCount > 1)
            {
                return "Models may only use their embedded binary buffer.";
            }

            if (bufferCount == 1)
            {
                var buffer = buffers[0];
                if (buffer.ValueKind != JsonValueKind.Object || !buffer.TryGetProperty("byteLength", out var length)
                    || !length.TryGetInt64(out bufferLength) || bufferLength < 1 || bufferLength > binLength)
                {
                    return "The model's binary buffer does not match its binary chunk.";
                }
            }
        }

        if (!root.TryGetProperty("bufferViews", out var views))
        {
            return null;
        }

        if (views.ValueKind != JsonValueKind.Array || (views.GetArrayLength() > 0 && bufferCount == 0))
        {
            return "The model's buffer views are malformed.";
        }

        foreach (var view in views.EnumerateArray())
        {
            if (view.ValueKind != JsonValueKind.Object
                || !view.TryGetProperty("buffer", out var bufferIndex) || !bufferIndex.TryGetInt32(out var index) || index != 0
                || !view.TryGetProperty("byteLength", out var lengthElement) || !lengthElement.TryGetInt64(out var length) || length < 1)
            {
                return "The model's buffer views are malformed.";
            }

            long viewOffset = 0;
            if (view.TryGetProperty("byteOffset", out var offsetElement) && (!offsetElement.TryGetInt64(out viewOffset) || viewOffset < 0))
            {
                return "The model's buffer views are malformed.";
            }

            if (viewOffset + length > bufferLength)
            {
                return "A buffer view points outside the model's binary data.";
            }
        }

        return null;
    }

    private static bool IsAllowedExtension(string name) =>
        AllowedExtensions.Contains(name)
        || (name.StartsWith("KHR_materials_", StringComparison.Ordinal) && name.Length <= 64 && name.All(c => char.IsAsciiLetterOrDigit(c) || c == '_'));

    /// <summary>Any property named "uri", at any depth, means the model references something outside itself.</summary>
    private static bool ContainsUri(JsonElement element)
    {
        switch (element.ValueKind)
        {
            case JsonValueKind.Object:
                foreach (var property in element.EnumerateObject())
                {
                    if (property.NameEquals("uri") || ContainsUri(property.Value))
                    {
                        return true;
                    }
                }

                return false;
            case JsonValueKind.Array:
                foreach (var item in element.EnumerateArray())
                {
                    if (ContainsUri(item))
                    {
                        return true;
                    }
                }

                return false;
            default:
                return false;
        }
    }

    private static int Count(JsonElement root, string name) =>
        root.TryGetProperty(name, out var list) && list.ValueKind == JsonValueKind.Array ? list.GetArrayLength() : 0;

    /// <summary>Echo only a short, plain-ASCII form of the offending name back to the admin.</summary>
    private static string Truncate(string value)
    {
        var safe = new string(value.Where(c => char.IsAsciiLetterOrDigit(c) || c == '_').Take(40).ToArray());
        return safe.Length == 0 ? "unnamed" : safe;
    }

    private static AppError Invalid(string message, string code = UploadErrors.InvalidModel) =>
        new(ErrorKind.Validation, code, message) { FieldErrors = new Dictionary<string, string[]> { ["file"] = [message] } };
}
