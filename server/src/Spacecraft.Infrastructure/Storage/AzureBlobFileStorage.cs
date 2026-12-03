using System.Runtime.CompilerServices;
using Azure;
using Azure.Identity;
using Azure.Storage.Blobs;
using Azure.Storage.Blobs.Models;
using Azure.Storage.Sas;
using Microsoft.Extensions.Options;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Storage;
using Spacecraft.Infrastructure.Configuration;

namespace Spacecraft.Infrastructure.Storage;

/// <summary>
/// Production storage on Azure Blob Storage (PLAN section 4.6). Public catalogue assets and private user content live
/// in separate private containers. Private reads use short-lived, read-only SAS URLs with pinned response headers:
/// user-delegation SAS under managed identity in production, account-key SAS against Azurite in tests.
/// </summary>
public sealed class AzureBlobFileStorage : IFileStorage, IDisposable
{
    private readonly BlobServiceClient _service;
    private readonly StorageSettings _settings;
    private readonly TimeProvider _time;
    private readonly SemaphoreSlim _delegationLock = new(1, 1);
    private UserDelegationKey? _delegationKey;
    private int _containersReady;

    public AzureBlobFileStorage(IOptions<StorageSettings> settings, TimeProvider time)
    {
        ArgumentNullException.ThrowIfNull(settings);
        _settings = settings.Value;
        _time = time;
        _service = string.IsNullOrWhiteSpace(_settings.AzureConnectionString)
            ? new BlobServiceClient(new Uri(_settings.AzureServiceUri!), new DefaultAzureCredential())
            : new BlobServiceClient(_settings.AzureConnectionString);
    }

    public async Task PutAsync(string key, Stream content, string contentType, CancellationToken cancellationToken)
    {
        var blob = await BlobAsync(key, cancellationToken);
        await blob.UploadAsync(content, new BlobUploadOptions { HttpHeaders = new BlobHttpHeaders { ContentType = contentType } }, cancellationToken);
    }

    public async Task<StoredFile?> OpenReadAsync(string key, CancellationToken cancellationToken)
    {
        var blob = await BlobAsync(key, cancellationToken);
        try
        {
            var response = await blob.DownloadStreamingAsync(cancellationToken: cancellationToken);
            var details = response.Value.Details;
            return new StoredFile(response.Value.Content, details.ContentType ?? StorageContentTypes.FromKey(key), details.ContentLength);
        }
        catch (RequestFailedException ex) when (ex.Status == 404)
        {
            return null;
        }
    }

    public async Task DeleteAsync(string key, CancellationToken cancellationToken)
    {
        var blob = await BlobAsync(key, cancellationToken);
        await blob.DeleteIfExistsAsync(DeleteSnapshotsOption.IncludeSnapshots, cancellationToken: cancellationToken);
    }

    public async Task<int> DeletePrefixAsync(string prefix, CancellationToken cancellationToken)
    {
        if (!StorageKeys.IsValidPrefix(prefix))
        {
            throw new ArgumentException("Not a valid storage prefix.", nameof(prefix));
        }

        await EnsureContainersAsync(cancellationToken);
        var container = ContainerFor(prefix);
        var count = 0;
        await foreach (var item in container.GetBlobsAsync(new GetBlobsOptions { Prefix = prefix }, cancellationToken))
        {
            await container.DeleteBlobIfExistsAsync(item.Name, DeleteSnapshotsOption.IncludeSnapshots, cancellationToken: cancellationToken);
            count++;
        }

        return count;
    }

    public async IAsyncEnumerable<StoredObjectInfo> ListAsync(string prefix, [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        if (!StorageKeys.IsValidPrefix(prefix))
        {
            throw new ArgumentException("Not a valid storage prefix.", nameof(prefix));
        }

        await EnsureContainersAsync(cancellationToken);
        await foreach (var item in ContainerFor(prefix).GetBlobsAsync(new GetBlobsOptions { Prefix = prefix }, cancellationToken))
        {
            if (StorageKeys.IsValid(item.Name))
            {
                yield return new StoredObjectInfo(item.Name, item.Properties.LastModified ?? item.Properties.CreatedOn ?? DateTimeOffset.MinValue);
            }
        }
    }

    public async Task<string> GetReadUrlAsync(string key, TimeSpan lifetime, CancellationToken cancellationToken)
    {
        var blob = await BlobAsync(key, cancellationToken);
        var expires = _time.GetUtcNow().Add(lifetime > MediaUrlSigner.MaxLifetime ? MediaUrlSigner.MaxLifetime : lifetime);
        var sas = new BlobSasBuilder(BlobSasPermissions.Read, expires)
        {
            BlobContainerName = blob.BlobContainerName,
            BlobName = blob.Name,
            Resource = "b",
            Protocol = SasProtocol.Https,
            ContentType = StorageContentTypes.FromKey(key),
            ContentDisposition = "inline",
        };

        if (blob.CanGenerateSasUri)
        {
            // Account key (Azurite in development and tests). Azurite serves http, so allow it there only.
            sas.Protocol = SasProtocol.HttpsAndHttp;
            return blob.GenerateSasUri(sas).ToString();
        }

        var delegation = await DelegationKeyAsync(expires, cancellationToken);
        var builder = new BlobUriBuilder(blob.Uri) { Sas = sas.ToSasQueryParameters(delegation, _service.AccountName) };
        return builder.ToUri().ToString();
    }

    public string GetPublicUrl(string key) => MediaPaths.For(key);

    public void Dispose() => _delegationLock.Dispose();

    private async Task<BlobClient> BlobAsync(string key, CancellationToken cancellationToken)
    {
        if (!StorageKeys.IsValid(key))
        {
            throw new ArgumentException("Not a valid storage key.", nameof(key));
        }

        await EnsureContainersAsync(cancellationToken);
        return ContainerFor(key).GetBlobClient(key);
    }

    private BlobContainerClient ContainerFor(string key) =>
        _service.GetBlobContainerClient(StorageKeys.IsPublic(key) ? _settings.CatalogueContainer : _settings.UserContentContainer);

    /// <summary>Containers are private (no anonymous access). In production they are provisioned up front; this covers Azurite.</summary>
    private async Task EnsureContainersAsync(CancellationToken cancellationToken)
    {
        if (Volatile.Read(ref _containersReady) == 1 || string.IsNullOrWhiteSpace(_settings.AzureConnectionString))
        {
            return;
        }

        await _service.GetBlobContainerClient(_settings.CatalogueContainer).CreateIfNotExistsAsync(PublicAccessType.None, cancellationToken: cancellationToken);
        await _service.GetBlobContainerClient(_settings.UserContentContainer).CreateIfNotExistsAsync(PublicAccessType.None, cancellationToken: cancellationToken);
        Volatile.Write(ref _containersReady, 1);
    }

    private async Task<UserDelegationKey> DelegationKeyAsync(DateTimeOffset neededUntil, CancellationToken cancellationToken)
    {
        await _delegationLock.WaitAsync(cancellationToken);
        try
        {
            if (_delegationKey is null || _delegationKey.SignedExpiresOn < neededUntil.AddMinutes(5))
            {
                var now = _time.GetUtcNow();
                _delegationKey = (await _service.GetUserDelegationKeyAsync(now.AddMinutes(-5), now.AddHours(6), cancellationToken)).Value;
            }

            return _delegationKey;
        }
        finally
        {
            _delegationLock.Release();
        }
    }
}
