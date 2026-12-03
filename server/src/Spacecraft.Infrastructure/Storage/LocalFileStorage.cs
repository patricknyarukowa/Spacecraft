using System.Runtime.CompilerServices;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Storage;
using Spacecraft.Infrastructure.Configuration;

namespace Spacecraft.Infrastructure.Storage;

/// <summary>
/// Development storage on local disk, outside the web root (PLAN section 4.6). Every key is validated and the
/// resolved path must stay under the root, so a key can never reach another folder.
/// </summary>
public sealed class LocalFileStorage : IFileStorage
{
    private readonly string _root;
    private readonly MediaUrlSigner _signer;

    public LocalFileStorage(IOptions<StorageSettings> settings, IHostEnvironment environment, MediaUrlSigner signer)
    {
        ArgumentNullException.ThrowIfNull(settings);
        ArgumentNullException.ThrowIfNull(environment);
        var configured = settings.Value.LocalRoot;
        _root = Path.GetFullPath(Path.IsPathRooted(configured) ? configured : Path.Combine(environment.ContentRootPath, configured));
        _signer = signer;
        Directory.CreateDirectory(_root);
    }

    public string Root => _root;

    public async Task PutAsync(string key, Stream content, string contentType, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(content);
        var path = Resolve(key);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);

        // Write to a temporary sibling, then move: readers never see a half-written file.
        var temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            await using (var file = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, useAsync: true))
            {
                await content.CopyToAsync(file, cancellationToken);
            }

            File.Move(temp, path, overwrite: true);
        }
        finally
        {
            if (File.Exists(temp))
            {
                File.Delete(temp);
            }
        }
    }

    public Task<StoredFile?> OpenReadAsync(string key, CancellationToken cancellationToken)
    {
        var path = Resolve(key);
        if (!File.Exists(path))
        {
            return Task.FromResult<StoredFile?>(null);
        }

        var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 81920, useAsync: true);
        return Task.FromResult<StoredFile?>(new StoredFile(stream, StorageContentTypes.FromKey(key), stream.Length));
    }

    public Task DeleteAsync(string key, CancellationToken cancellationToken)
    {
        var path = Resolve(key);
        if (File.Exists(path))
        {
            File.Delete(path);
        }

        return Task.CompletedTask;
    }

    public Task<int> DeletePrefixAsync(string prefix, CancellationToken cancellationToken)
    {
        if (!StorageKeys.IsValidPrefix(prefix))
        {
            throw new ArgumentException("Not a valid storage prefix.", nameof(prefix));
        }

        var directory = Resolve(prefix[..^1]);
        if (!Directory.Exists(directory))
        {
            return Task.FromResult(0);
        }

        var count = Directory.EnumerateFiles(directory, "*", SearchOption.AllDirectories).Count();
        Directory.Delete(directory, recursive: true);
        return Task.FromResult(count);
    }

    public async IAsyncEnumerable<StoredObjectInfo> ListAsync(string prefix, [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        if (!StorageKeys.IsValidPrefix(prefix))
        {
            throw new ArgumentException("Not a valid storage prefix.", nameof(prefix));
        }

        var directory = Resolve(prefix[..^1]);
        if (!Directory.Exists(directory))
        {
            yield break;
        }

        foreach (var path in Directory.EnumerateFiles(directory, "*", SearchOption.AllDirectories))
        {
            cancellationToken.ThrowIfCancellationRequested();
            var key = Path.GetRelativePath(_root, path).Replace(Path.DirectorySeparatorChar, '/');
            if (StorageKeys.IsValid(key))
            {
                yield return new StoredObjectInfo(key, File.GetLastWriteTimeUtc(path));
            }
        }

        await Task.CompletedTask;
    }

    public Task<string> GetReadUrlAsync(string key, TimeSpan lifetime, CancellationToken cancellationToken) =>
        Task.FromResult(_signer.CreateUrl(key, lifetime));

    public string GetPublicUrl(string key) => MediaPaths.For(key);

    internal string Resolve(string key)
    {
        if (!StorageKeys.IsValid(key))
        {
            throw new ArgumentException("Not a valid storage key.", nameof(key));
        }

        var full = Path.GetFullPath(Path.Combine(_root, key.Replace('/', Path.DirectorySeparatorChar)));
        var rootWithSeparator = _root.EndsWith(Path.DirectorySeparatorChar) ? _root : _root + Path.DirectorySeparatorChar;
        return full.StartsWith(rootWithSeparator, StringComparison.Ordinal)
            ? full
            : throw new ArgumentException("The key resolves outside the storage root.", nameof(key));
    }
}

/// <summary>Development and test scanner: accepts everything. Production wiring is documented in SECURITY.md section 4.</summary>
public sealed class NoOpMalwareScanner : IMalwareScanner
{
    public Task<MalwareScanVerdict> ScanAsync(Stream content, CancellationToken cancellationToken) =>
        Task.FromResult(MalwareScanVerdict.Clean);
}
