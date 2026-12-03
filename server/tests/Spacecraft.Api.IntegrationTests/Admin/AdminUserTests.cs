using System.Net;
using System.Net.Http.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Application.Admin;
using Spacecraft.Application.Auth;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Audit;
using Spacecraft.Domain.Auth;
using Spacecraft.Domain.Users;
using Spacecraft.Infrastructure.Admin;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Api.IntegrationTests.Admin;

[Collection(DatabaseTests.Name)]
public sealed class AdminUserTests(SqlServerFixture db)
{
    private const string TempPassword = "a fresh temporary passphrase";
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    private DatabaseApiFactory Factory => db.Factory;

    [Fact]
    public async Task Users_can_be_searched_filtered_sorted_and_paged()
    {
        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);
        var tag = Guid.NewGuid().ToString("N")[..10];
        for (var i = 0; i < 3; i++)
        {
            await TestAccounts.CreateAsync(Factory, email: $"{tag}-{i}@example.test");
        }

        await TestAccounts.CreateAsync(Factory, email: $"{tag}-off@example.test", status: UserStatus.Deactivated);

        using var page1 = await admin.Get($"/api/v1/admin/users?search={tag}&sort=email&pageSize=2&page=1");
        var first = await page1.ReadAsync<PagedResponse<AdminUserSummary>>();
        first.TotalCount.Should().Be(4);
        first.Items.Select(u => u.Email).Should().Equal($"{tag}-0@example.test", $"{tag}-1@example.test");
        first.Items.Should().OnlyContain(u => u.Roles.Contains(RoleNames.User));

        using var page2 = await admin.Get($"/api/v1/admin/users?search={tag.ToUpperInvariant()}&sort=-email&pageSize=2&page=2");
        (await page2.ReadAsync<PagedResponse<AdminUserSummary>>()).Items.Select(u => u.Email)
            .Should().Equal($"{tag}-1@example.test", $"{tag}-0@example.test");

        using var deactivated = await admin.Get($"/api/v1/admin/users?search={tag}&status=deactivated");
        (await deactivated.ReadAsync<PagedResponse<AdminUserSummary>>()).Items.Should().ContainSingle().Which.Email.Should().Be($"{tag}-off@example.test");
    }

    [Fact]
    public async Task Search_treats_like_wildcards_literally_and_sort_input_never_reaches_sql()
    {
        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);

        using var wildcard = await admin.Get("/api/v1/admin/users?search=%25");
        using var injection = await admin.Get("/api/v1/admin/users?sort=email%3BDROP%20TABLE%20Users");
        using var roleFilter = await admin.Get("/api/v1/admin/users?role=Admin&pageSize=100");

        (await wildcard.ReadAsync<PagedResponse<AdminUserSummary>>()).TotalCount.Should().Be(0);
        injection.StatusCode.Should().Be(HttpStatusCode.OK);
        (await roleFilter.ReadAsync<PagedResponse<AdminUserSummary>>()).Items.Should().Contain(u => u.Id == admin.Account.Id)
            .And.OnlyContain(u => u.Roles.Contains(RoleNames.Admin));
    }

    [Fact]
    public async Task User_detail_never_exposes_secrets()
    {
        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);
        var target = await AdminTestHelpers.SignInAsync(Factory, admin: false);

        using var response = await admin.Get($"/api/v1/admin/users/{target.Account.Id}");
        var raw = await response.Content.ReadAsStringAsync(_ct);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await response.ReadAsync<AdminUserDetail>()).ActiveSessions.Should().Be(1);
        raw.Should().NotContainAny("passwordHash", "securityStamp", "concurrencyStamp", "AQAAAA");

        using var missing = await admin.Get($"/api/v1/admin/users/{Guid.NewGuid()}");
        missing.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Deactivation_blocks_sign_in_and_kills_existing_sessions_at_once()
    {
        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);
        var target = await TestAccounts.CreateAsync(Factory);
        using var client = Factory.CreateClient();
        var session = await TestAccounts.LoginMobileAsync(client, target);

        using var deactivate = await admin.Send(HttpMethod.Post, $"/api/v1/admin/users/{target.Id}/deactivate");
        deactivate.StatusCode.Should().Be(HttpStatusCode.OK);
        (await deactivate.ReadAsync<AdminUserDetail>()).User.Status.Should().Be(UserStatus.Deactivated);

        using var withOldToken = await TestAccounts.GetWithTokenAsync(client, "/api/v1/account", session.AccessToken);
        withOldToken.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        using var refresh = await client.PostAsJsonAsync("/api/v1/auth/refresh", new RefreshRequest(session.RefreshToken), _ct);
        refresh.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        using var login = await TestAccounts.LoginAsync(client, target.Email, target.Password, ClientType.Mobile);
        login.StatusCode.Should().Be(HttpStatusCode.Forbidden); // Phase 2 contract: correct password on a deactivated account

        await using var scope = Factory.Services.CreateAsyncScope();
        var context = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        (await context.RefreshTokens.AnyAsync(t => t.UserId == target.Id && t.RevokedAt == null, _ct)).Should().BeFalse();
        (await context.AuditLogs.AnyAsync(a => a.Action == AuditActions.AdminUserDeactivated && a.TargetId == target.Id.ToString("D") && a.ActorUserId == admin.Account.Id, _ct))
            .Should().BeTrue();

        using var activate = await admin.Send(HttpMethod.Post, $"/api/v1/admin/users/{target.Id}/activate");
        activate.StatusCode.Should().Be(HttpStatusCode.OK);
        using var again = await TestAccounts.LoginAsync(client, target.Email, target.Password, ClientType.Mobile);
        again.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Admins_cannot_act_on_themselves_and_the_refusal_is_audited()
    {
        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);
        var id = admin.Account.Id;

        foreach (var (path, body) in new (string, object?)[]
        {
            ($"/api/v1/admin/users/{id}/deactivate", null),
            ($"/api/v1/admin/users/{id}/activate", null),
            ($"/api/v1/admin/users/{id}/password-reset-email", null),
            ($"/api/v1/admin/users/{id}/temporary-password", new TemporaryPasswordRequest(TempPassword)),
            ($"/api/v1/admin/users/{id}/two-factor/disable", null),
        })
        {
            using var response = await admin.Send(HttpMethod.Post, path, body);
            response.StatusCode.Should().Be(HttpStatusCode.Conflict, path);
            (await response.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("self_action");
        }

        await using var scope = Factory.Services.CreateAsyncScope();
        var denied = await scope.ServiceProvider.GetRequiredService<AppDbContext>().AuditLogs
            .Where(a => a.ActorUserId == id && a.Outcome == AuditOutcome.Denied).CountAsync(_ct);
        denied.Should().Be(5);
    }

    [Fact]
    public async Task The_last_active_admin_cannot_be_deactivated()
    {
        await db.ResetAsync();
        var onlyAdmin = await TestAccounts.CreateAsync(Factory, admin: true);
        var ghost = Guid.NewGuid(); // an actor whose own admin account has meanwhile disappeared

        await using var scope = Factory.Services.CreateAsyncScope();
        var service = scope.ServiceProvider.GetRequiredService<AdminUserService>();
        var result = await service.DeactivateAsync(ghost, onlyAdmin.Id, new RequestContext("127.0.0.1", null), _ct);

        result.Error!.Code.Should().Be("last_admin");
        var context = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        (await context.Users.SingleAsync(u => u.Id == onlyAdmin.Id, _ct)).Status.Should().Be(UserStatus.Active);
        (await context.AuditLogs.AnyAsync(a => a.Outcome == AuditOutcome.Denied && a.TargetId == onlyAdmin.Id.ToString("D"), _ct)).Should().BeTrue();
    }

    [Fact]
    public async Task Another_admin_can_be_deactivated_while_one_remains()
    {
        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);
        var other = await TestAccounts.CreateAsync(Factory, admin: true);

        using var response = await admin.Send(HttpMethod.Post, $"/api/v1/admin/users/{other.Id}/deactivate");

        response.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Reset_email_sends_a_single_use_link_to_the_user_only()
    {
        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);
        var target = await TestAccounts.CreateAsync(Factory);

        using var response = await admin.Send(HttpMethod.Post, $"/api/v1/admin/users/{target.Id}/password-reset-email");
        var body = await response.Content.ReadAsStringAsync(_ct);

        response.StatusCode.Should().Be(HttpStatusCode.Accepted);
        var email = Factory.Emails.To(target.Email).Should().ContainSingle().Subject;
        var token = FakeEmailSender.LinkFragment(email)["token"];
        body.Should().NotContain(token);
        Factory.Emails.To(admin.Account.Email).Should().BeEmpty();

        using var client = Factory.CreateClient();
        using var reset = await client.PostAsJsonAsync("/api/v1/auth/reset-password",
            new ResetPasswordRequest(target.Email, token, "a brand new passphrase"), _ct);
        reset.StatusCode.Should().Be(HttpStatusCode.NoContent);
        using var reuse = await client.PostAsJsonAsync("/api/v1/auth/reset-password",
            new ResetPasswordRequest(target.Email, token, "another new passphrase"), _ct);
        reuse.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task Temporary_password_forces_a_change_ends_sessions_and_is_never_echoed_or_stored()
    {
        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);
        var target = await TestAccounts.CreateAsync(Factory);
        using var client = Factory.CreateClient();
        var session = await TestAccounts.LoginMobileAsync(client, target);

        using var response = await admin.Send(HttpMethod.Post, $"/api/v1/admin/users/{target.Id}/temporary-password", new TemporaryPasswordRequest(TempPassword));

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await response.Content.ReadAsStringAsync(_ct)).Should().BeEmpty();

        using var oldSession = await TestAccounts.GetWithTokenAsync(client, "/api/v1/account", session.AccessToken);
        oldSession.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        using var oldPassword = await TestAccounts.LoginAsync(client, target.Email, target.Password, ClientType.Mobile);
        oldPassword.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        using var temp = await TestAccounts.LoginAsync(client, target.Email, TempPassword, ClientType.Mobile);
        var outcome = await temp.ReadAsync<LoginResponse>();
        outcome.Session.Should().BeNull();
        outcome.PasswordChange.Should().NotBeNull("a temporary password only allows choosing a new one");

        var notice = Factory.Emails.To(target.Email).Should().ContainSingle().Subject;
        (notice.TextBody + notice.HtmlBody).Should().NotContain(TempPassword);

        await using var scope = Factory.Services.CreateAsyncScope();
        var context = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var audit = await context.AuditLogs.Where(a => a.Action == AuditActions.AdminTemporaryPassword && a.TargetId == target.Id.ToString("D")).ToListAsync(_ct);
        audit.Should().ContainSingle().Which.DetailsJson.Should().BeNull();
        (await context.Users.SingleAsync(u => u.Id == target.Id, _ct)).PasswordHash.Should().NotContain(TempPassword);
    }

    [Fact]
    public async Task Temporary_passwords_must_pass_the_policy_and_breach_check()
    {
        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);
        var target = await TestAccounts.CreateAsync(Factory);

        using var shortOne = await admin.Send(HttpMethod.Post, $"/api/v1/admin/users/{target.Id}/temporary-password", new TemporaryPasswordRequest("short"));
        using var breached = await admin.Send(HttpMethod.Post, $"/api/v1/admin/users/{target.Id}/temporary-password",
            new TemporaryPasswordRequest(FakeBreachedPasswordChecker.BreachedPassword));

        shortOne.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        breached.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await breached.Content.ReadAsStringAsync(_ct)).Should().NotContain(FakeBreachedPasswordChecker.BreachedPassword);
    }

    [Fact]
    public async Task Password_actions_on_deactivated_accounts_are_refused()
    {
        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);
        var target = await TestAccounts.CreateAsync(Factory, status: UserStatus.Deactivated);

        using var email = await admin.Send(HttpMethod.Post, $"/api/v1/admin/users/{target.Id}/password-reset-email");
        using var temp = await admin.Send(HttpMethod.Post, $"/api/v1/admin/users/{target.Id}/temporary-password", new TemporaryPasswordRequest(TempPassword));

        email.StatusCode.Should().Be(HttpStatusCode.Conflict);
        temp.StatusCode.Should().Be(HttpStatusCode.Conflict);
        Factory.Emails.To(target.Email).Should().BeEmpty();
    }

    [Fact]
    public async Task Audit_log_lists_admin_actions_newest_first_with_filters()
    {
        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);
        var target = await TestAccounts.CreateAsync(Factory);
        (await admin.Send(HttpMethod.Post, $"/api/v1/admin/users/{target.Id}/deactivate")).Dispose();
        (await admin.Send(HttpMethod.Post, $"/api/v1/admin/users/{target.Id}/activate")).Dispose();

        using var response = await admin.Get($"/api/v1/admin/audit-logs?actorUserId={admin.Account.Id}&targetType=User&targetId={target.Id}");
        var logs = await response.ReadAsync<PagedResponse<AuditLogEntry>>();

        logs.Items.Select(l => l.Action).Should().Equal(AuditActions.AdminUserActivated, AuditActions.AdminUserDeactivated);
        logs.Items.Should().OnlyContain(l => l.ActorEmail == admin.Account.Email);

        using var filters = await admin.Get("/api/v1/admin/audit-logs/filters");
        (await filters.ReadAsync<AuditLogFilters>()).Actions.Should().Contain(AuditActions.AdminTemporaryPassword);

        using var badRange = await admin.Get("/api/v1/admin/audit-logs?from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z");
        badRange.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }
}
