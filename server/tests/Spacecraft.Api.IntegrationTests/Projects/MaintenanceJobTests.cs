using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Spacecraft.Api.IntegrationTests.Admin;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Audit;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Storage;
using Spacecraft.Infrastructure.Maintenance;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Api.IntegrationTests.Projects;

/// <summary>The daily jobs (PLAN section 4.7), run directly against the real database and local storage.</summary>
[Collection(DatabaseTests.Name)]
public sealed class MaintenanceJobTests(SqlServerFixture db)
{
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    private DatabaseApiFactory Factory => db.Factory;

    [Fact]
    public async Task Projects_deleted_more_than_30_days_ago_are_purged_with_their_files()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        await user.GiveConsentAsync();
        var expired = await user.CreateProjectAsync(ProjectType.Room, "Expired");
        var recent = await user.CreateProjectAsync(ProjectType.Room, "Recent");
        var active = await user.CreateProjectAsync(ProjectType.Room, "Active");
        await Factory.WithDbAsync(async d =>
        {
            await d.Projects.IgnoreQueryFilters().Where(p => p.Id == expired.Id).ExecuteUpdateAsync(s => s.SetProperty(p => p.DeletedAt, DateTimeOffset.UtcNow.AddDays(-31)), _ct);
            await d.Projects.IgnoreQueryFilters().Where(p => p.Id == recent.Id).ExecuteUpdateAsync(s => s.SetProperty(p => p.DeletedAt, DateTimeOffset.UtcNow.AddDays(-29)), _ct);
        });

        var purged = await RunAsync<SoftDeletePurgeJob>();

        purged.Should().BeGreaterThanOrEqualTo(1);
        await Factory.WithDbAsync(async d =>
        {
            var remaining = await d.Projects.IgnoreQueryFilters().Where(p => p.OwnerId == user.Account.Id).Select(p => p.Name).ToListAsync(_ct);
            remaining.Should().BeEquivalentTo(["Recent", "Active"]);
            (await d.Rooms.IgnoreQueryFilters().AnyAsync(r => r.ProjectId == expired.Id, _ct)).Should().BeFalse("rooms cascade with the project");
            var prefix = StorageKeys.ProjectPrefix(user.Account.Id, expired.Id);
            (await d.StorageDeletions.AnyAsync(s => s.Key == prefix && s.IsPrefix && s.Reason == "ProjectPurged", _ct)).Should().BeTrue();
        });
        _ = active;
    }

    [Fact]
    public async Task Long_expired_refresh_tokens_are_removed()
    {
        var account = await TestAccounts.CreateAsync(Factory);
        await TestAccounts.LoginMobileAsync(Factory.CreateClient(), account);
        await TestAccounts.LoginMobileAsync(Factory.CreateClient(), account);
        await Factory.WithDbAsync(async d =>
        {
            var oldest = await d.RefreshTokens.Where(t => t.UserId == account.Id).OrderBy(t => t.CreatedAt).FirstAsync(_ct);
            await d.RefreshTokens.Where(t => t.Id == oldest.Id).ExecuteUpdateAsync(s => s.SetProperty(t => t.ExpiresAt, DateTimeOffset.UtcNow.AddDays(-31)), _ct);
        });

        await RunAsync<TokenCleanupJob>();

        (await Factory.WithDbAsync(d => d.RefreshTokens.CountAsync(t => t.UserId == account.Id, _ct))).Should().Be(1);
    }

    [Fact]
    public async Task Audit_ip_addresses_are_cleared_after_12_months()
    {
        var actor = Guid.NewGuid();
        await Factory.WithDbAsync(async d =>
        {
            d.AuditLogs.Add(AuditLog.Create(actor, AuditActions.PasswordChanged, "User", actor.ToString("D"), AuditOutcome.Success, "203.0.113.7", null, DateTimeOffset.UtcNow.AddDays(-400)));
            d.AuditLogs.Add(AuditLog.Create(actor, AuditActions.LogoutEverywhere, "User", actor.ToString("D"), AuditOutcome.Success, "203.0.113.8", null, DateTimeOffset.UtcNow.AddDays(-10)));
            await d.SaveChangesAsync(_ct);
        });

        await RunAsync<AuditRetentionJob>();

        var rows = await Factory.WithDbAsync(d => d.AuditLogs.AsNoTracking().Where(a => a.ActorUserId == actor).OrderBy(a => a.OccurredAt).ToListAsync(_ct));
        rows.Should().HaveCount(2, "entries are kept; only the IP address is minimised");
        rows[0].IpAddress.Should().BeNull();
        rows[1].IpAddress.Should().Be("203.0.113.8");
    }

    [Fact]
    public async Task Old_unreferenced_files_are_swept_and_everything_else_is_kept()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        await user.GiveConsentAsync();
        var project = await user.CreateProjectAsync(ProjectType.Room);
        using var roomsResponse = await user.Get($"/api/v1/projects/{project.Id}/rooms");
        var room = (await roomsResponse.ReadAsync<IReadOnlyList<Application.Projects.RoomResponse>>()).Single();
        var photo = await user.AddPhotoAsync(room.Id);
        var texture = await user.AddWallTextureAsync(photo.Id, room.Geometry.Walls[0].Id);
        var plan = await user.AddFloorPlanAsync(project.Id);
        var planKeys = new[] { StorageKeys.FloorPlanMain(user.Account.Id, project.Id, plan.Id), StorageKeys.FloorPlanThumbnail(user.Account.Id, project.Id, plan.Id) };

        var storage = Factory.Services.GetRequiredService<IFileStorage>();
        var oldOrphan = StorageKeys.PhotoMain(user.Account.Id, project.Id, room.Id, Guid.NewGuid());
        var youngOrphan = StorageKeys.PhotoMain(user.Account.Id, project.Id, room.Id, Guid.NewGuid());
        await storage.PutAsync(oldOrphan, new MemoryStream([1, 2, 3]), "image/webp", _ct);
        await storage.PutAsync(youngOrphan, new MemoryStream([1, 2, 3]), "image/webp", _ct);
        var referenced = StorageKeys.PhotoMain(user.Account.Id, project.Id, room.Id, photo.Id);
        Age(oldOrphan, TimeSpan.FromDays(2));
        Age(referenced, TimeSpan.FromDays(2));
        Age(StorageKeys.PhotoThumbnail(user.Account.Id, project.Id, room.Id, photo.Id), TimeSpan.FromDays(2));
        var textureKey = StorageKeys.WallTexture(StorageKeys.PhotoPrefix(user.Account.Id, project.Id, room.Id, photo.Id), texture.Id);
        var orphanTexture = StorageKeys.WallTexture(StorageKeys.PhotoPrefix(user.Account.Id, project.Id, room.Id, photo.Id), Guid.NewGuid());
        await storage.PutAsync(orphanTexture, new MemoryStream([1, 2, 3]), "image/webp", _ct);
        Age(textureKey, TimeSpan.FromDays(2));
        Age(orphanTexture, TimeSpan.FromDays(2));
        var orphanPlan = StorageKeys.FloorPlanMain(user.Account.Id, project.Id, Guid.NewGuid());
        await storage.PutAsync(orphanPlan, new MemoryStream([1, 2, 3]), "image/webp", _ct);
        Age(orphanPlan, TimeSpan.FromDays(2));
        foreach (var key in planKeys)
        {
            Age(key, TimeSpan.FromDays(2));
        }

        var swept = await RunAsync<OrphanBlobSweepJob>();

        swept.Should().BeGreaterThanOrEqualTo(1);
        File.Exists(PathOf(oldOrphan)).Should().BeFalse();
        File.Exists(PathOf(youngOrphan)).Should().BeTrue("files younger than 24 hours may belong to an upload in progress");
        File.Exists(PathOf(referenced)).Should().BeTrue();
        File.Exists(PathOf(textureKey)).Should().BeTrue("wall textures are referenced by WallTexture.StorageKey");
        File.Exists(PathOf(orphanTexture)).Should().BeFalse();
        planKeys.Should().OnlyContain(k => File.Exists(PathOf(k)), "floor plans are referenced by FloorPlan.StorageKey and ThumbnailKey");
        File.Exists(PathOf(orphanPlan)).Should().BeFalse();
        using var stillServed = await Factory.CreateClient().GetAsync(photo.Url, _ct);
        stillServed.StatusCode.Should().Be(System.Net.HttpStatusCode.OK);
    }

    [Fact]
    public async Task The_sweep_stops_without_deleting_when_too_many_files_look_orphaned()
    {
        var storage = Factory.Services.GetRequiredService<IFileStorage>();
        var prefix = $"users/{Guid.NewGuid():D}/projects/{Guid.NewGuid():D}/";
        var keys = Enumerable.Range(0, OrphanBlobSweepJob.SafetyLimit + 1).Select(i => $"{prefix}f{i}.webp").ToList();
        foreach (var key in keys)
        {
            await storage.PutAsync(key, new MemoryStream([1]), "image/webp", _ct);
            Age(key, TimeSpan.FromDays(3));
        }

        try
        {
            var swept = await RunAsync<OrphanBlobSweepJob>();

            swept.Should().Be(0);
            keys.Should().OnlyContain(k => File.Exists(PathOf(k)));
        }
        finally
        {
            await storage.DeletePrefixAsync(prefix, _ct);
        }
    }

    [Fact]
    public void Every_storage_key_column_is_checked_by_the_orphan_sweep()
    {
        // A new column holding storage keys must be added to OrphanBlobSweepJob, or the sweep would delete its files.
        using var scope = Factory.Services.CreateScope();
        var model = scope.ServiceProvider.GetRequiredService<AppDbContext>().Model;
        var keyColumns = model.GetEntityTypes()
            .Where(e => e.ClrType.Namespace?.StartsWith("Spacecraft.", StringComparison.Ordinal) == true && e.ClrType != typeof(StorageDeletion))
            .SelectMany(e => e.GetProperties().Where(p => p.ClrType == typeof(string) && p.Name.EndsWith("Key", StringComparison.Ordinal))
                .Select(p => $"{e.ClrType.Name}.{p.Name}"))
            .ToHashSet(StringComparer.Ordinal);

        keyColumns.Should().BeEquivalentTo(OrphanBlobSweepJob.CheckedColumns);
    }

    [Fact]
    public async Task A_job_already_running_elsewhere_is_skipped()
    {
        // Unpooled: closing a pooled connection would keep its session, and so the lock, alive in the pool.
        await using var holder = new SqlConnection(new SqlConnectionStringBuilder(db.ConnectionString) { Pooling = false }.ConnectionString);
        await holder.OpenAsync(_ct);
        await using (var command = holder.CreateCommand())
        {
            command.CommandText = "EXEC sp_getapplock @Resource = 'spacecraft:job:token-cleanup', @LockMode = 'Exclusive', @LockOwner = 'Session'";
            await command.ExecuteNonQueryAsync(_ct);
        }

        (await RunAsync<TokenCleanupJob>()).Should().BeNull("another instance holds the job's lock");

        await holder.CloseAsync();
        (await RunAsync<TokenCleanupJob>()).Should().NotBeNull();
    }

    private async Task<int?> RunAsync<TJob>() where TJob : IMaintenanceJob
    {
        await using var scope = Factory.Services.CreateAsyncScope();
        var job = scope.ServiceProvider.GetRequiredService<TJob>();
        return await scope.ServiceProvider.GetRequiredService<MaintenanceRunner>().RunAsync(job, _ct);
    }

    private string PathOf(string key) => Path.Combine(Factory.StorageRoot, key.Replace('/', Path.DirectorySeparatorChar));

    private void Age(string key, TimeSpan age) => File.SetLastWriteTimeUtc(PathOf(key), DateTime.UtcNow - age);
}
