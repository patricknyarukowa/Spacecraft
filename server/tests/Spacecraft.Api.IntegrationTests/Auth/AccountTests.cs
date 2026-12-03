using System.Net;
using System.Net.Http.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Application.Auth;
using Spacecraft.Domain.Audit;
using Spacecraft.Domain.Auth;
using Spacecraft.Domain.Storage;
using Spacecraft.Domain.Users;
using Spacecraft.Infrastructure.Auth;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Api.IntegrationTests.Auth;

[Collection(DatabaseTests.Name)]
public sealed class AccountTests(SqlServerFixture db)
{
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;
    private DatabaseApiFactory Factory => db.Factory;

    [Fact]
    public async Task Profile_can_be_read_and_updated()
    {
        var (client, session, account) = await SignInAsync();

        using var update = await TestAccounts.SendWithTokenAsync(client, HttpMethod.Put, "/api/v1/account", session.AccessToken,
            new UpdateProfileRequest("  Grace  Hopper "));
        update.StatusCode.Should().Be(HttpStatusCode.OK);

        using var get = await TestAccounts.GetWithTokenAsync(client, "/api/v1/account", session.AccessToken);
        var profile = await get.ReadAsync<AccountResponse>();
        profile.Id.Should().Be(account.Id);
        profile.DisplayName.Should().Be("Grace Hopper");
        profile.PhotoConsentVersion.Should().BeNull();
    }

    [Fact]
    public async Task Photo_consent_must_be_for_the_current_notice_version()
    {
        var (client, session, _) = await SignInAsync();

        using var stale = await TestAccounts.SendWithTokenAsync(client, HttpMethod.Post, "/api/v1/account/photo-consent", session.AccessToken,
            new PhotoConsentRequest(PrivacyNotice.CurrentPhotoNoticeVersion + 1));
        using var current = await TestAccounts.SendWithTokenAsync(client, HttpMethod.Post, "/api/v1/account/photo-consent", session.AccessToken,
            new PhotoConsentRequest(PrivacyNotice.CurrentPhotoNoticeVersion));

        stale.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        current.StatusCode.Should().Be(HttpStatusCode.OK);
        (await current.ReadAsync<AccountResponse>()).PhotoConsentVersion.Should().Be(PrivacyNotice.CurrentPhotoNoticeVersion);
    }

    [Fact]
    public async Task Sign_out_everywhere_ends_every_session()
    {
        var (client, session, account) = await SignInAsync();
        var other = await TestAccounts.LoginMobileAsync(client, account);

        using var response = await TestAccounts.SendWithTokenAsync(client, HttpMethod.Post, "/api/v1/account/logout-everywhere", session.AccessToken);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        foreach (var s in new[] { session, other })
        {
            using var access = await TestAccounts.GetWithTokenAsync(client, "/api/v1/account", s.AccessToken);
            access.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
            using var refresh = await client.PostAsJsonAsync("/api/v1/auth/refresh", new RefreshRequest(s.RefreshToken), _ct);
            refresh.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        }
    }

    [Fact]
    public async Task Deleting_the_account_needs_the_password_and_erases_everything()
    {
        var (client, session, account) = await SignInAsync();

        using var wrong = await TestAccounts.SendWithTokenAsync(client, HttpMethod.Delete, "/api/v1/account", session.AccessToken,
            new DeleteAccountRequest("not my password"));
        wrong.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        using var deleted = await TestAccounts.SendWithTokenAsync(client, HttpMethod.Delete, "/api/v1/account", session.AccessToken,
            new DeleteAccountRequest(account.Password));
        deleted.StatusCode.Should().Be(HttpStatusCode.Accepted);

        await using var scope = Factory.Services.CreateAsyncScope();
        var context = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        (await context.Users.AnyAsync(u => u.Id == account.Id, _ct)).Should().BeFalse();
        (await context.RefreshTokens.AnyAsync(t => t.UserId == account.Id, _ct)).Should().BeFalse();
        (await context.StorageDeletions.AnyAsync(d => d.Key == StorageDeletion.UserPrefix(account.Id) && d.IsPrefix, _ct)).Should().BeTrue();
        (await context.AuditLogs.AnyAsync(a => a.ActorUserId == account.Id && a.Action == AuditActions.AccountDeleted, _ct)).Should().BeTrue();

        using var access = await TestAccounts.GetWithTokenAsync(client, "/api/v1/account", session.AccessToken);
        access.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        using var login = await TestAccounts.LoginAsync(client, account.Email, account.Password, ClientType.Mobile);
        login.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task Parallel_wrong_passwords_on_account_deletion_are_all_counted_and_lock_once()
    {
        // The delete-account password check is a second place to guess passwords. It must count failures as
        // atomically as sign-in does (ADR-066), or parallel guesses escape the lockout.
        var (client, session, account) = await SignInAsync();

        var responses = await Task.WhenAll(Enumerable.Range(0, LockoutPolicy.MaxFailedAttempts).Select(_ =>
            TestAccounts.SendWithTokenAsync(Factory.CreateClient(), HttpMethod.Delete, "/api/v1/account", session.AccessToken,
                new DeleteAccountRequest("definitely wrong password"))));
        foreach (var response in responses)
        {
            response.StatusCode.Should().Be(HttpStatusCode.BadRequest, await response.Content.ReadAsStringAsync(_ct));
            response.Dispose();
        }

        await using var scope = Factory.Services.CreateAsyncScope();
        var user = await scope.ServiceProvider.GetRequiredService<AppDbContext>().Users.AsNoTracking().SingleAsync(u => u.Id == account.Id, _ct);
        user.ConsecutiveLockouts.Should().Be(1, "racing guesses must neither escape the lockout nor escalate it twice");
        user.LockoutEnd.Should().BeCloseTo(DateTimeOffset.UtcNow.AddMinutes(15), TimeSpan.FromMinutes(1));

        using var locked = await TestAccounts.SendWithTokenAsync(client, HttpMethod.Delete, "/api/v1/account", session.AccessToken,
            new DeleteAccountRequest(account.Password));
        locked.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
    }

    [Fact]
    public async Task Photo_consent_is_recorded_and_audited()
    {
        var (client, session, account) = await SignInAsync();

        using var response = await TestAccounts.SendWithTokenAsync(client, HttpMethod.Post, "/api/v1/account/photo-consent", session.AccessToken,
            new PhotoConsentRequest(PrivacyNotice.CurrentPhotoNoticeVersion));

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        await using var scope = Factory.Services.CreateAsyncScope();
        var context = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var user = await context.Users.AsNoTracking().SingleAsync(u => u.Id == account.Id, _ct);
        user.PhotoConsentVersion.Should().Be(PrivacyNotice.CurrentPhotoNoticeVersion);
        user.PhotoConsentAt.Should().BeCloseTo(DateTimeOffset.UtcNow, TimeSpan.FromMinutes(1));
        var entry = await context.AuditLogs.AsNoTracking().SingleAsync(a => a.ActorUserId == account.Id && a.Action == AuditActions.PhotoConsentGranted, _ct);
        entry.DetailsJson.Should().Contain($"\"version\":{PrivacyNotice.CurrentPhotoNoticeVersion}");
    }

    [Fact]
    public async Task Withdrawing_photo_consent_clears_it_and_is_audited()
    {
        var (client, session, account) = await SignInAsync();
        using var grant = await TestAccounts.SendWithTokenAsync(client, HttpMethod.Post, "/api/v1/account/photo-consent", session.AccessToken,
            new PhotoConsentRequest(PrivacyNotice.CurrentPhotoNoticeVersion));
        grant.StatusCode.Should().Be(HttpStatusCode.OK);

        using var withdraw = await TestAccounts.SendWithTokenAsync(client, HttpMethod.Delete, "/api/v1/account/photo-consent", session.AccessToken);

        withdraw.StatusCode.Should().Be(HttpStatusCode.OK);
        (await withdraw.ReadAsync<AccountResponse>()).PhotoConsentVersion.Should().BeNull();
        await using var scope = Factory.Services.CreateAsyncScope();
        var context = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var user = await context.Users.AsNoTracking().SingleAsync(u => u.Id == account.Id, _ct);
        user.PhotoConsentVersion.Should().BeNull();
        user.PhotoConsentAt.Should().BeNull();
        (await context.AuditLogs.AsNoTracking().CountAsync(a => a.ActorUserId == account.Id && a.Action == AuditActions.PhotoConsentWithdrawn, _ct))
            .Should().Be(1);
    }

    [Fact]
    public async Task A_signed_in_user_can_acknowledge_the_current_privacy_notice_only()
    {
        var (client, session, account) = await SignInAsync();

        using var stale = await TestAccounts.SendWithTokenAsync(client, HttpMethod.Post, "/api/v1/account/privacy-notice", session.AccessToken,
            new PrivacyNoticeRequest(PrivacyNotice.CurrentNoticeVersion - 1));
        using var current = await TestAccounts.SendWithTokenAsync(client, HttpMethod.Post, "/api/v1/account/privacy-notice", session.AccessToken,
            new PrivacyNoticeRequest(PrivacyNotice.CurrentNoticeVersion));

        stale.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        current.StatusCode.Should().Be(HttpStatusCode.OK);
        (await current.ReadAsync<AccountResponse>()).PrivacyNoticeVersion.Should().Be(PrivacyNotice.CurrentNoticeVersion);
        await using var scope = Factory.Services.CreateAsyncScope();
        var context = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var user = await context.Users.AsNoTracking().SingleAsync(u => u.Id == account.Id, _ct);
        user.PrivacyNoticeAcceptedAt.Should().BeCloseTo(DateTimeOffset.UtcNow, TimeSpan.FromMinutes(1));
        var entry = await context.AuditLogs.AsNoTracking().SingleAsync(a => a.ActorUserId == account.Id && a.Action == AuditActions.PrivacyNoticeAccepted, _ct);
        entry.DetailsJson.Should().Contain($"\"version\":{PrivacyNotice.CurrentNoticeVersion}");
    }

    [Fact]
    public async Task The_last_active_admin_cannot_delete_their_account()
    {
        await db.ResetAsync();
        var admin = await TestAccounts.CreateAsync(Factory, admin: true);
        var client = Factory.CreateClient();
        var session = await TestAccounts.LoginMobileAsync(client, admin);

        using var refused = await TestAccounts.SendWithTokenAsync(client, HttpMethod.Delete, "/api/v1/account", session.AccessToken,
            new DeleteAccountRequest(admin.Password));
        refused.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await refused.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("last_admin");

        await TestAccounts.CreateAsync(Factory, admin: true);
        using var allowed = await TestAccounts.SendWithTokenAsync(client, HttpMethod.Delete, "/api/v1/account", session.AccessToken,
            new DeleteAccountRequest(admin.Password));
        allowed.StatusCode.Should().Be(HttpStatusCode.Accepted);
    }

    [Fact]
    public async Task Deactivation_revokes_outstanding_access_tokens()
    {
        var (client, session, account) = await SignInAsync();
        await using (var scope = Factory.Services.CreateAsyncScope())
        {
            await scope.ServiceProvider.GetRequiredService<AppDbContext>().Users
                .Where(u => u.Id == account.Id)
                .ExecuteUpdateAsync(s => s.SetProperty(u => u.Status, UserStatus.Deactivated), _ct);

            // The Phase 3 admin action evicts the cache; without eviction the change applies within 30 seconds.
            scope.ServiceProvider.GetRequiredService<UserSessionCache>().Invalidate(account.Id);
        }

        using var access = await TestAccounts.GetWithTokenAsync(client, "/api/v1/account", session.AccessToken);
        using var refresh = await client.PostAsJsonAsync("/api/v1/auth/refresh", new RefreshRequest(session.RefreshToken), _ct);

        access.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        refresh.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task Account_endpoints_require_authentication()
    {
        var client = Factory.CreateClient();

        using var get = await client.GetAsync("/api/v1/account", _ct);
        using var delete = await client.SendAsync(new HttpRequestMessage(HttpMethod.Delete, "/api/v1/account")
        {
            Content = JsonContent.Create(new DeleteAccountRequest("whatever")),
        }, _ct);

        get.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        delete.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    private async Task<(HttpClient Client, AuthSession Session, TestAccount Account)> SignInAsync()
    {
        var account = await TestAccounts.CreateAsync(Factory);
        var client = Factory.CreateClient();
        return (client, await TestAccounts.LoginMobileAsync(client, account), account);
    }
}
