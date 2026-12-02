using System.Buffers.Binary;
using System.Text;
using Spacecraft.Application.Catalogue;
using Spacecraft.Application.Common;

namespace Spacecraft.Application.Tests.Catalogue;

/// <summary>Builds GLB containers byte by byte, so every header and chunk field can be corrupted on purpose.</summary>
public static class Glb
{
    public const string MinimalJson =
        """{"asset":{"version":"2.0"},"meshes":[{"primitives":[{"attributes":{"POSITION":0}}]}],"accessors":[{"bufferView":0,"componentType":5126,"count":3,"type":"VEC3"}],"bufferViews":[{"buffer":0,"byteLength":36}],"buffers":[{"byteLength":36}]}""";

    public static byte[] Build(string json = MinimalJson, int binBytes = 36, uint version = 2, uint magic = 0x46546C67, int? declaredLength = null, byte[]? trailing = null)
    {
        var jsonBytes = Pad(Encoding.UTF8.GetBytes(json), (byte)' ');
        var bin = binBytes > 0 ? Pad(new byte[binBytes], 0) : [];
        using var stream = new MemoryStream();
        var total = 12 + 8 + jsonBytes.Length + (bin.Length > 0 ? 8 + bin.Length : 0) + (trailing?.Length ?? 0);
        Write(stream, magic);
        Write(stream, version);
        Write(stream, (uint)(declaredLength ?? total));
        Write(stream, (uint)jsonBytes.Length);
        Write(stream, 0x4E4F534A);
        stream.Write(jsonBytes);
        if (bin.Length > 0)
        {
            Write(stream, (uint)bin.Length);
            Write(stream, 0x004E4942);
            stream.Write(bin);
        }

        if (trailing is not null)
        {
            stream.Write(trailing);
        }

        return stream.ToArray();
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

public sealed class GlbInspectorTests
{
    private readonly GlbInspector _inspector = new();

    [Fact]
    public void A_minimal_self_contained_model_passes()
    {
        var result = _inspector.Inspect(Glb.Build());

        result.IsSuccess.Should().BeTrue(result.IsSuccess ? null : result.Error!.Message);
        result.Value.MeshCount.Should().Be(1);
        result.Value.GltfVersion.Should().Be(2);
    }

    [Fact]
    public void Allowed_extensions_pass_and_are_reported()
    {
        var json = Glb.MinimalJson.Replace("{\"asset\"", "{\"extensionsUsed\":[\"KHR_draco_mesh_compression\",\"KHR_materials_clearcoat\"],\"asset\"", StringComparison.Ordinal);

        _inspector.Inspect(Glb.Build(json)).Value.ExtensionsUsed.Should().Equal("KHR_draco_mesh_compression", "KHR_materials_clearcoat");
    }

    [Theory]
    [InlineData("""{"uri":"https://evil.example/x.bin","byteLength":36}""")]
    [InlineData("""{"uri":"data:application/octet-stream;base64,AAAA","byteLength":36}""")]
    [InlineData("""{"uri":"../../etc/passwd","byteLength":36}""")]
    public void External_and_data_uris_are_rejected(string buffer)
    {
        var json = Glb.MinimalJson.Replace("\"buffers\":[{\"byteLength\":36}]", $"\"buffers\":[{buffer}]", StringComparison.Ordinal);

        Reject(Glb.Build(json)).Message.Should().Contain("self-contained");
    }

    [Fact]
    public void An_image_uri_anywhere_is_rejected()
    {
        var json = Glb.MinimalJson.Replace("{\"asset\"", "{\"images\":[{\"uri\":\"http://169.254.169.254/latest\"}],\"asset\"", StringComparison.Ordinal);

        Reject(Glb.Build(json)).Message.Should().Contain("self-contained");
    }

    [Fact]
    public void Embedded_images_must_use_an_allowed_type()
    {
        var json = Glb.MinimalJson.Replace("{\"asset\"", "{\"images\":[{\"bufferView\":0,\"mimeType\":\"image/svg+xml\"}],\"asset\"", StringComparison.Ordinal);

        Reject(Glb.Build(json)).Message.Should().Contain("Embedded textures");
    }

    [Fact]
    public void Unknown_extensions_are_rejected_and_not_echoed_raw()
    {
        var json = Glb.MinimalJson.Replace("{\"asset\"", "{\"extensionsRequired\":[\"EVIL_<script>alert(1)</script>\"],\"asset\"", StringComparison.Ordinal);

        var error = Reject(Glb.Build(json));

        error.Message.Should().Contain("not allowed").And.NotContain("<");
    }

    [Fact]
    public void Wrong_magic_version_or_length_is_rejected()
    {
        Reject(Glb.Build(magic: 0x12345678)).Code.Should().Be(UploadErrors.UnsupportedType);
        Reject(Glb.Build(version: 1)).Message.Should().Contain("2.0");
        Reject(Glb.Build(declaredLength: 10_000)).Message.Should().Contain("declared length");
    }

    [Fact]
    public void Trailing_bytes_and_extra_chunks_are_rejected()
    {
        _inspector.Inspect(Glb.Build(trailing: [1, 2, 3, 4])).IsSuccess.Should().BeFalse();
        _inspector.Inspect(Glb.Build(trailing: new byte[12])).IsSuccess.Should().BeFalse();
    }

    [Fact]
    public void Buffer_views_outside_the_binary_chunk_are_rejected()
    {
        var json = Glb.MinimalJson.Replace("\"bufferViews\":[{\"buffer\":0,\"byteLength\":36}]", "\"bufferViews\":[{\"buffer\":0,\"byteOffset\":32,\"byteLength\":36}]", StringComparison.Ordinal);

        Reject(Glb.Build(json)).Message.Should().Contain("outside");
    }

    [Fact]
    public void A_buffer_larger_than_the_binary_chunk_is_rejected()
    {
        var json = Glb.MinimalJson.Replace("\"buffers\":[{\"byteLength\":36}]", "\"buffers\":[{\"byteLength\":4096}]", StringComparison.Ordinal);

        Reject(Glb.Build(json)).Message.Should().Contain("binary buffer");
    }

    [Fact]
    public void A_second_buffer_is_rejected()
    {
        var json = Glb.MinimalJson.Replace("\"buffers\":[{\"byteLength\":36}]", "\"buffers\":[{\"byteLength\":36},{\"byteLength\":4}]", StringComparison.Ordinal);

        Reject(Glb.Build(json)).Message.Should().Contain("embedded binary buffer");
    }

    [Fact]
    public void Models_without_meshes_or_with_a_wrong_asset_version_are_rejected()
    {
        Reject(Glb.Build("""{"asset":{"version":"2.0"}}""", binBytes: 0)).Message.Should().Contain("no meshes");
        Reject(Glb.Build(Glb.MinimalJson.Replace("\"2.0\"", "\"1.0\"", StringComparison.Ordinal))).Message.Should().Contain("version 2");
    }

    [Fact]
    public void Deeply_nested_and_malformed_json_is_rejected()
    {
        var deep = "{\"asset\":{\"version\":\"2.0\"},\"extras\":" + new string('[', 200) + new string(']', 200) + "}";

        Reject(Glb.Build(deep, binBytes: 0)).Message.Should().Contain("not valid");
        Reject(Glb.Build("{\"asset\":", binBytes: 0)).Message.Should().Contain("not valid");
    }

    [Fact]
    public void Tiny_and_oversized_inputs_are_rejected()
    {
        _inspector.Inspect(new byte[10]).IsSuccess.Should().BeFalse();
        Reject(new byte[GlbInspector.MaxBytes + 1]).Code.Should().Be(UploadErrors.TooLarge);
    }

    private AppError Reject(byte[] glb)
    {
        var result = _inspector.Inspect(glb);
        result.IsSuccess.Should().BeFalse();
        result.Error!.FieldErrors.Should().ContainKey("file");
        return result.Error;
    }
}
