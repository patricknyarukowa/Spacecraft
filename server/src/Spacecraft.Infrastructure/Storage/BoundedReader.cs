namespace Spacecraft.Infrastructure.Storage;

public static class BoundedReader
{
    /// <summary>
    /// Reads a whole stream into memory, giving up (null) as soon as it passes <paramref name="maxBytes"/>, so a lying
    /// Content-Length or a chunked body can never make the server buffer more than the limit.
    /// </summary>
    public static async Task<byte[]?> ReadAsync(Stream content, int maxBytes, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(content);
        using var buffer = new MemoryStream();
        var chunk = new byte[81920];
        int read;
        while ((read = await content.ReadAsync(chunk, cancellationToken)) > 0)
        {
            if (buffer.Length + read > maxBytes)
            {
                return null;
            }

            buffer.Write(chunk, 0, read);
        }

        return buffer.ToArray();
    }
}
