using System.Net;
using System.Net.Http.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Application.Auth;
using Spacecraft.Domain.Audit;
using Spacecraft.Domain.Auth;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Api.IntegrationTests.Auth;

[Collection(DatabaseTests.Name)]
public sealed class PasswordTests(SqlServerFixture db)
{
    private const string NewPassword = "an entirely new passphrase";

    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;
    private DatabaseApiFactory Factory => db.Factory;

    [Fact]
    public async Task Forgot_password_answers_the_same_for_unknown_addresses_and_emails_only_real_ones()
    {
        var account = await TestAccounts.CreateAsync(Factory);
        var unknown = TestAccounts.NewEmail();
        var client = Factory.CreateClient();

        using var known = await client.PostAsJsonAsync("/api/v1/auth/forgot-password", new EmailRequest(account.Email), _ct);
        using var missing = await client.PostAsJsonAsync("/api/v1/auth/forgot-password", new EmailRequest(unknown), _ct);

        known.StatusCode.Should().Be(HttpStatusCode.Accepted);
        missing.StatusCode.Should().Be(HttpStatusCode.Accepted);
        (await known.Content.ReadAsStringAsync(_ct)).Should().Be(await missing.Content.ReadAsStringAsync(_ct));
        Factory.Emails.To(account.Email).Should().ContainSingle();
        Factory.Emails.To(unknown).Should().BeEmpty();
    }

    [Fact]
    public async Task Reset_link_sets_a_new_password_once_and_ends_every_session()
    {
        var account = await TestAccounts.CreateAsync(Factory);
        var client = Factory.CreateClient();
        var before = await TestAccounts.LoginMobileAsync(client, account);

        using (await client.PostAsJsonAsync("/api/v1/auth/forgot-password", new EmailRequest(account.Email), _ct)) { }
        var link = FakeEmailSender.LinkFragment(Factory.Emails.To(account.Email)[^1]);
        link["email"].Should().Be(account.Email);

        using var reset = await client.PostAsJsonAsync("/api/v1/auth/reset-password",
            new ResetPasswordRequest(account.Email, link["token"], NewPassword), _ct);
        reset.StatusCode.Should().Be(HttpStatusCode.NoContent);

        using var reuse = await client.PostAsJsonAsync("/api/v1/auth/reset-password",
            new ResetPasswordRequest(account.Email, link["token"], "yet another passphrase"), _ct);
        reuse.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await reuse.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("invalid_link");

        await AssertSessionEndedAsync(client, before);
        using var oldPassword = await TestAccounts.LoginAsync(client, account.Email, account.Password, ClientType.Mobile);
        oldPassword.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        using var newPassword = await TestAccounts.LoginAsync(client, account.Email, NewPassword, ClientType.Mobile);
        newPassword.StatusCode.Should().Be(HttpStatusCode.OK);
        Factory.Emails.To(account.Email).Should().Contain(m => m.Subject.Contains("was changed", StringComparison.Ordinal));
        await AssertAuditedAsync(account.Id, AuditActions.PasswordReset);
    }

    [Fact]
    public async Task A_weak_new_password_keeps_the_reset_link_usable()
    {
        var account = await TestAccounts.CreateAsync(Factory);
        var client = Factory.CreateClient();
        using (await client.PostAsJsonAsync("/api/v1/auth/forgot-password", new EmailRequest(account.Email), _ct)) { }
        var token = FakeEmailSender.LinkFragment(Factory.Emails.To(account.Email)[^1])["token"];

        using var weak = await client.PostAsJsonAsync("/api/v1/auth/reset-password",
            new ResetPasswordRequest(account.Email, token, FakeBreachedPasswordChecker.BreachedPassword), _ct);
        using var strong = await client.PostAsJsonAsync("/api/v1/auth/reset-password",
            new ResetPasswordRequest(account.Email, token, NewPassword), _ct);

        weak.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await weak.ReadProblemAsync()).GetProperty("errors").TryGetProperty("newPassword", out _).Should().BeTrue();
        strong.StatusCode.Should().Be(HttpStatusCode.NoContent);
    }

    [Fact]
    public async Task Resetting_confirms_an_unconfirmed_email()
    {
        var account = await TestAccounts.CreateAsync(Factory, confirmed: false);
        var client = Factory.CreateClient();
        using (await client.PostAsJsonAsync("/api/v1/auth/forgot-password", new EmailRequest(account.Email), _ct)) { }
        var token = FakeEmailSender.LinkFragment(Factory.Emails.To(account.Email)[^1])["token"];

        using (await client.PostAsJsonAsync("/api/v1/auth/reset-password", new ResetPasswordRequest(account.Email, token, NewPassword), _ct)) { }
        using var login = await TestAccounts.LoginAsync(client, account.Email, NewPassword, ClientType.Mobile);

        login.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Change_password_needs_the_current_password_and_signs_out_other_sessions()
    {
        var account = await TestAccounts.CreateAsync(Factory);
        var client = Factory.CreateClient();
        var other = await TestAccounts.LoginMobileAsync(client, account);
        var current = await TestAccounts.LoginMobileAsync(client, account);

        using var wrong = await TestAccounts.SendWithTokenAsync(client, HttpMethod.Post, "/api/v1/auth/change-password", current.AccessToken,
            new ChangePasswordRequest("not my password at all", NewPassword, ClientType.Mobile));
        wrong.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await wrong.ReadProblemAsync()).GetProperty("errors").TryGetProperty("currentPassword", out _).Should().BeTrue();

        using var changed = await TestAccounts.SendWithTokenAsync(client, HttpMethod.Post, "/api/v1/auth/change-password", current.AccessToken,
            new ChangePasswordRequest(account.Password, NewPassword, ClientType.Mobile));
        changed.StatusCode.Should().Be(HttpStatusCode.OK);
        var fresh = await changed.ReadAsync<AuthSession>();

        await AssertSessionEndedAsync(client, other);
        await AssertSessionEndedAsync(client, current);
        using var stillIn = await TestAccounts.GetWithTokenAsync(client, "/api/v1/account", fresh.AccessToken);
        stillIn.StatusCode.Should().Be(HttpStatusCode.OK, "the caller keeps a fresh session");
        await AssertAuditedAsync(account.Id, AuditActions.PasswordChanged);
    }

    [Fact]
    public async Task A_forced_password_change_issues_only_a_scoped_token_until_the_password_is_changed()
    {
        var account = await TestAccounts.CreateAsync(Factory, mustChangePassword: true);
        var client = Factory.CreateClient();

        using var login = await TestAccounts.LoginAsync(client, account.Email, account.Password, ClientType.Mobile);
        login.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await login.ReadAsync<LoginResponse>();
        body.Session.Should().BeNull();
        body.PasswordChange!.ExpiresIn.Should().Be(300);
        var changeToken = body.PasswordChange.ChangeToken;

        using (var elsewhere = await TestAccounts.GetWithTokenAsync(client, "/api/v1/account", changeToken))
        {
            elsewhere.StatusCode.Should().Be(HttpStatusCode.Forbidden, "the scoped token only works for change-password");
        }

        using (var same = await TestAccounts.SendWithTokenAsync(client, HttpMethod.Post, "/api/v1/auth/change-password", changeToken,
            new ChangePasswordRequest(null, account.Password, ClientType.Mobile)))
        {
            same.StatusCode.Should().Be(HttpStatusCode.BadRequest, "the temporary password cannot be kept");
        }

        using var changed = await TestAccounts.SendWithTokenAsync(client, HttpMethod.Post, "/api/v1/auth/change-password", changeToken,
            new ChangePasswordRequest(null, NewPassword, ClientType.Mobile));
        changed.StatusCode.Should().Be(HttpStatusCode.OK);
        var session = await changed.ReadAsync<AuthSession>();
        using (var account2 = await TestAccounts.GetWithTokenAsync(client, "/api/v1/account", session.AccessToken))
        {
            account2.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        using var replay = await TestAccounts.SendWithTokenAsync(client, HttpMethod.Post, "/api/v1/auth/change-password", changeToken,
            new ChangePasswordRequest(null, "a third long passphrase", ClientType.Mobile));
        replay.StatusCode.Should().Be(HttpStatusCode.Unauthorized, "the change token dies with the old security stamp");
    }

    [Fact]
    public async Task A_full_session_token_cannot_skip_the_current_password()
    {
        var account = await TestAccounts.CreateAsync(Factory);
        var client = Factory.CreateClient();
        var session = await TestAccounts.LoginMobileAsync(client, account);

        using var response = await TestAccounts.SendWithTokenAsync(client, HttpMethod.Post, "/api/v1/auth/change-password", session.AccessToken,
            new ChangePasswordRequest(null, NewPassword, ClientType.Mobile));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    private static async Task AssertSessionEndedAsync(HttpClient client, AuthSession session)
    {
        using var access = await TestAccounts.GetWithTokenAsync(client, "/api/v1/account", session.AccessToken);
        access.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        using var refresh = await client.PostAsJsonAsync("/api/v1/auth/refresh", new RefreshRequest(session.RefreshToken), TestContext.Current.CancellationToken);
        refresh.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    private async Task AssertAuditedAsync(Guid userId, string action)
    {
        await using var scope = Factory.Services.CreateAsyncScope();
        (await scope.ServiceProvider.GetRequiredService<AppDbContext>().AuditLogs
            .AnyAsync(a => a.ActorUserId == userId && a.Action == action && a.Outcome == AuditOutcome.Success, _ct))
            .Should().BeTrue();
    }
}
