using System.Net;
using System.Net.Http.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.JsonWebTokens;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Application.Admin;
using Spacecraft.Application.Auth;
using Spacecraft.Domain.Audit;
using Spacecraft.Domain.Auth;
using Spacecraft.Infrastructure.Auth;
using Spacecraft.Infrastructure.Identity;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Api.IntegrationTests.Auth;

/// <summary>
/// Admin two-step verification (ADR-105). Codes come from the real clock: each test takes a base time step and uses at
/// most that step and the next (both inside the accepted drift), because a step can only be used once.
/// </summary>
[Collection(DatabaseTests.Name)]
public sealed class TwoFactorTests(SqlServerFixture db)
{
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    private DatabaseApiFactory Factory => db.Factory;

    [Fact]
    public async Task Turning_it_on_returns_recovery_codes_ends_other_sessions_and_marks_the_new_session()
    {
        var admin = await TestAccounts.CreateAsync(Factory, admin: true);
        var client = Factory.CreateClient();
        var current = await TestAccounts.LoginMobileAsync(client, admin);
        var other = await TestAccounts.LoginMobileAsync(client, admin);
        var step = Totp.TimeStep(DateTimeOffset.UtcNow);

        using var setup = await TestAccounts.SendWithTokenAsync(client, HttpMethod.Post, "/api/v1/account/two-factor/setup", current.AccessToken);
        setup.StatusCode.Should().Be(HttpStatusCode.OK);
        var secret = await setup.ReadAsync<TwoFactorSetupResponse>();
        secret.AuthenticatorUri.Should().StartWith("otpauth://totp/Spacecraft%3A").And.Contain("issuer=Spacecraft");
        var key = DecodeBase32(secret.SharedKey);

        using var wrong = await Enable(client, current.AccessToken, Totp.Code(key, step + 5));
        wrong.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        using var enabled = await Enable(client, current.AccessToken, Totp.Code(key, step));

        enabled.StatusCode.Should().Be(HttpStatusCode.OK);
        var result = await enabled.ReadAsync<TwoFactorEnabledResponse>();
        result.RecoveryCodes.Should().HaveCount(10).And.OnlyHaveUniqueItems();
        IsMultiFactor(result.Session.AccessToken).Should().BeTrue();
        result.Session.User.TwoFactorEnabled.Should().BeTrue();
        foreach (var ended in new[] { current, other })
        {
            using var access = await TestAccounts.GetWithTokenAsync(client, "/api/v1/account", ended.AccessToken);
            access.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
            using var refresh = await client.PostAsJsonAsync("/api/v1/auth/refresh", new RefreshRequest(ended.RefreshToken), _ct);
            refresh.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        }

        // Refreshing keeps the session marked.
        using var refreshed = await client.PostAsJsonAsync("/api/v1/auth/refresh", new RefreshRequest(result.Session.RefreshToken), _ct);
        IsMultiFactor((await refreshed.ReadAsync<AuthSession>()).AccessToken).Should().BeTrue();
        (await AuditCountAsync(admin.Id, AuditActions.TwoFactorEnabled)).Should().Be(1);
        Factory.Emails.To(admin.Email).Should().Contain(m => m.Subject == "Two-step verification is on");
        await using var scope = Factory.Services.CreateAsyncScope();
        var stored = await scope.ServiceProvider.GetRequiredService<AppDbContext>().Users.AsNoTracking().SingleAsync(u => u.Id == admin.Id, _ct);
        stored.TotpSecret.Should().StartWith("v1.").And.NotContain(secret.SharedKey.Replace(" ", string.Empty, StringComparison.Ordinal));
        stored.TotpPendingSecret.Should().BeNull();
    }

    [Fact]
    public async Task Signing_in_needs_a_code_and_the_challenge_token_opens_nothing_else()
    {
        var (admin, key) = await AdminWithTwoFactorAsync();
        var client = Factory.CreateClient();
        var step = Totp.TimeStep(DateTimeOffset.UtcNow);

        var challenge = await PasswordStepAsync(client, admin);
        using var elsewhere = await TestAccounts.GetWithTokenAsync(client, "/api/v1/account", challenge.ChallengeToken);
        elsewhere.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        using var wrong = await SecondStepAsync(client, challenge.ChallengeToken, "000000");
        wrong.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        using var right = await SecondStepAsync(client, challenge.ChallengeToken, Totp.Code(key, step));

        right.StatusCode.Should().Be(HttpStatusCode.OK);
        var session = (await right.ReadAsync<LoginResponse>()).Session!;
        IsMultiFactor(session.AccessToken).Should().BeTrue();
        using var account = await TestAccounts.GetWithTokenAsync(client, "/api/v1/account", session.AccessToken);
        account.StatusCode.Should().Be(HttpStatusCode.OK);

        // The same code can't be used again, even inside its 30 seconds; the next one works.
        var again = await PasswordStepAsync(client, admin);
        using var replay = await SecondStepAsync(client, again.ChallengeToken, Totp.Code(key, step));
        replay.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        using var next = await SecondStepAsync(client, again.ChallengeToken, Totp.Code(key, step + 1));
        next.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task A_recovery_code_works_once_and_the_owner_is_told()
    {
        var (admin, _, codes) = await AdminWithTwoFactorAndCodesAsync();
        var client = Factory.CreateClient();

        var first = await PasswordStepAsync(client, admin);
        using var used = await SecondStepAsync(client, first.ChallengeToken, codes[3].ToLowerInvariant());
        used.StatusCode.Should().Be(HttpStatusCode.OK);
        var second = await PasswordStepAsync(client, admin);
        using var reused = await SecondStepAsync(client, second.ChallengeToken, codes[3]);

        reused.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await AuditCountAsync(admin.Id, AuditActions.TwoFactorRecoveryCodeUsed)).Should().Be(1);
        Factory.Emails.To(admin.Email).Should().Contain(m => m.Subject == "A recovery code was used to sign in" && m.TextBody.Contains("9 left"));
        using var status = await TestAccounts.GetWithTokenAsync(client, "/api/v1/account/two-factor",
            (await used.ReadAsync<LoginResponse>()).Session!.AccessToken);
        (await status.ReadAsync<TwoFactorStatusResponse>()).RecoveryCodesLeft.Should().Be(9);
    }

    [Fact]
    public async Task Wrong_codes_count_towards_the_lockout_so_the_right_code_is_refused_after_five()
    {
        var (admin, key) = await AdminWithTwoFactorAsync();
        var client = Factory.CreateClient();
        var challenge = await PasswordStepAsync(client, admin);

        for (var i = 0; i < LockoutPolicy.MaxFailedAttempts; i++)
        {
            using var wrong = await SecondStepAsync(client, challenge.ChallengeToken, $"00000{i}");
            wrong.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        }

        using var locked = await SecondStepAsync(client, challenge.ChallengeToken, Totp.Code(key, Totp.TimeStep(DateTimeOffset.UtcNow)));
        locked.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
        using var password = await TestAccounts.LoginAsync(client, admin.Email, admin.Password, ClientType.Mobile);
        password.StatusCode.Should().Be(HttpStatusCode.Unauthorized, "the password step is locked out too");
    }

    [Fact]
    public async Task The_password_step_does_not_reset_the_failure_count()
    {
        var (admin, _) = await AdminWithTwoFactorAsync();
        var client = Factory.CreateClient();

        for (var i = 0; i < LockoutPolicy.MaxFailedAttempts - 1; i++)
        {
            using var wrong = await SecondStepAsync(client, (await PasswordStepAsync(client, admin)).ChallengeToken, "111111");
            wrong.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        }

        // Signing in with the right password each time didn't wipe the count: the fifth wrong code locks the account.
        using var fifth = await SecondStepAsync(client, (await PasswordStepAsync(client, admin)).ChallengeToken, "111111");
        fifth.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        using var locked = await TestAccounts.LoginAsync(client, admin.Email, admin.Password, ClientType.Mobile);
        locked.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task Two_step_settings_are_for_admins_only()
    {
        var user = await TestAccounts.CreateAsync(Factory);
        var client = Factory.CreateClient();
        var session = await TestAccounts.LoginMobileAsync(client, user);

        using var forbidden = await TestAccounts.SendWithTokenAsync(client, HttpMethod.Post, "/api/v1/account/two-factor/setup", session.AccessToken);
        using var anonymous = await client.GetAsync("/api/v1/account/two-factor", _ct);

        forbidden.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        anonymous.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task When_required_the_admin_console_needs_a_verified_session_and_setup_stays_reachable()
    {
        using var required = Factory.WithSettings(("TwoFactor:RequiredForAdmins", "true"));
        var admin = await TestAccounts.CreateAsync(Factory, admin: true);
        var client = required.CreateClient();
        var session = await TestAccounts.LoginMobileAsync(client, admin);
        var step = Totp.TimeStep(DateTimeOffset.UtcNow);

        using var refused = await TestAccounts.GetWithTokenAsync(client, "/api/v1/admin/users", session.AccessToken);
        refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        using var status = await TestAccounts.GetWithTokenAsync(client, "/api/v1/account/two-factor", session.AccessToken);
        (await status.ReadAsync<TwoFactorStatusResponse>()).Should().Be(new TwoFactorStatusResponse(false, 0, true, false));

        using var setup = await TestAccounts.SendWithTokenAsync(client, HttpMethod.Post, "/api/v1/account/two-factor/setup", session.AccessToken);
        var key = DecodeBase32((await setup.ReadAsync<TwoFactorSetupResponse>()).SharedKey);
        using var enabled = await Enable(client, session.AccessToken, Totp.Code(key, step));
        var verified = (await enabled.ReadAsync<TwoFactorEnabledResponse>()).Session;

        using var allowed = await TestAccounts.GetWithTokenAsync(client, "/api/v1/admin/users", verified.AccessToken);
        allowed.StatusCode.Should().Be(HttpStatusCode.OK);
        using var detail = await TestAccounts.GetWithTokenAsync(client, $"/api/v1/admin/users/{admin.Id}", verified.AccessToken);
        (await detail.ReadAsync<AdminUserDetail>()).User.TwoFactorEnabled.Should().BeTrue();
    }

    [Fact]
    public async Task Turning_it_off_needs_the_password_and_a_code()
    {
        var (admin, key) = await AdminWithTwoFactorAsync();
        var client = Factory.CreateClient();
        var step = Totp.TimeStep(DateTimeOffset.UtcNow);
        var challenge = await PasswordStepAsync(client, admin);
        using var signedIn = await SecondStepAsync(client, challenge.ChallengeToken, Totp.Code(key, step));
        var session = (await signedIn.ReadAsync<LoginResponse>()).Session!;

        using var wrongPassword = await Disable(client, session.AccessToken, "not the password at all", Totp.Code(key, step + 1));
        using var wrongCode = await Disable(client, session.AccessToken, admin.Password, "123123");
        using var disabled = await Disable(client, session.AccessToken, admin.Password, Totp.Code(key, step + 1));

        (await wrongPassword.ReadProblemAsync()).GetProperty("errors").TryGetProperty("password", out _).Should().BeTrue();
        (await wrongCode.ReadProblemAsync()).GetProperty("errors").TryGetProperty("code", out _).Should().BeTrue();
        disabled.StatusCode.Should().Be(HttpStatusCode.NoContent);
        using var login = await TestAccounts.LoginAsync(client, admin.Email, admin.Password, ClientType.Mobile);
        (await login.ReadAsync<LoginResponse>()).Session.Should().NotBeNull("only the password is needed now");
        (await AuditCountAsync(admin.Id, AuditActions.TwoFactorDisabled)).Should().Be(1);
        Factory.Emails.To(admin.Email).Should().Contain(m => m.Subject == "Two-step verification is off");
        await using var scope = Factory.Services.CreateAsyncScope();
        var context = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        (await context.TwoFactorRecoveryCodes.CountAsync(c => c.UserId == admin.Id, _ct)).Should().Be(0);
        (await context.Users.AsNoTracking().SingleAsync(u => u.Id == admin.Id, _ct)).TotpSecret.Should().BeNull();
    }

    [Fact]
    public async Task New_recovery_codes_replace_the_old_set()
    {
        var (admin, key, oldCodes) = await AdminWithTwoFactorAndCodesAsync();
        var client = Factory.CreateClient();
        var step = Totp.TimeStep(DateTimeOffset.UtcNow);
        using var signedIn = await SecondStepAsync(client, (await PasswordStepAsync(client, admin)).ChallengeToken, Totp.Code(key, step));
        var session = (await signedIn.ReadAsync<LoginResponse>()).Session!;

        using var regenerated = await TestAccounts.SendWithTokenAsync(client, HttpMethod.Post, "/api/v1/account/two-factor/recovery-codes",
            session.AccessToken, new TwoFactorCodeRequest(Totp.Code(key, step + 1)));

        regenerated.StatusCode.Should().Be(HttpStatusCode.OK);
        var fresh = (await regenerated.ReadAsync<RecoveryCodesResponse>()).RecoveryCodes;
        fresh.Should().HaveCount(10).And.NotIntersectWith(oldCodes);
        var old = await PasswordStepAsync(client, admin);
        using var refused = await SecondStepAsync(client, old.ChallengeToken, oldCodes[0]);
        refused.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        using var accepted = await SecondStepAsync(client, old.ChallengeToken, fresh[0]);
        accepted.StatusCode.Should().Be(HttpStatusCode.OK);
        (await AuditCountAsync(admin.Id, AuditActions.TwoFactorRecoveryCodesRegenerated)).Should().Be(1);
    }

    [Fact]
    public async Task A_forced_password_change_comes_after_the_second_step_and_keeps_the_mark()
    {
        var (admin, key) = await AdminWithTwoFactorAsync(mustChangePassword: true);
        var client = Factory.CreateClient();
        var challenge = await PasswordStepAsync(client, admin);

        using var second = await SecondStepAsync(client, challenge.ChallengeToken, Totp.Code(key, Totp.TimeStep(DateTimeOffset.UtcNow)));
        var response = await second.ReadAsync<LoginResponse>();
        response.Session.Should().BeNull();
        response.PasswordChange.Should().NotBeNull();
        using var changed = await TestAccounts.SendWithTokenAsync(client, HttpMethod.Post, "/api/v1/auth/change-password",
            response.PasswordChange!.ChangeToken, new ChangePasswordRequest(null, "a brand new admin passphrase", ClientType.Mobile));

        changed.StatusCode.Should().Be(HttpStatusCode.OK);
        IsMultiFactor((await changed.ReadAsync<AuthSession>()).AccessToken).Should().BeTrue();
    }

    [Fact]
    public async Task A_challenge_token_for_someone_whose_password_changed_is_dead()
    {
        var (admin, key) = await AdminWithTwoFactorAsync();
        var client = Factory.CreateClient();
        var challenge = await PasswordStepAsync(client, admin);
        await using (var scope = Factory.Services.CreateAsyncScope())
        {
            var users = scope.ServiceProvider.GetRequiredService<Microsoft.AspNetCore.Identity.UserManager<AppUser>>();
            await users.UpdateSecurityStampAsync((await users.FindByIdAsync(admin.Id.ToString()))!);
            scope.ServiceProvider.GetRequiredService<UserSessionCache>().Invalidate(admin.Id);
        }

        using var stale = await SecondStepAsync(client, challenge.ChallengeToken, Totp.Code(key, Totp.TimeStep(DateTimeOffset.UtcNow)));
        stale.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task Another_admin_can_turn_it_off_for_someone_who_lost_their_phone_and_their_sessions_end()
    {
        var (locked, key) = await AdminWithTwoFactorAsync();
        var client = Factory.CreateClient();
        using var signedIn = await SecondStepAsync(client, (await PasswordStepAsync(client, locked)).ChallengeToken,
            Totp.Code(key, Totp.TimeStep(DateTimeOffset.UtcNow)));
        var oldSession = (await signedIn.ReadAsync<LoginResponse>()).Session!;
        var helper = await TestAccounts.CreateAsync(Factory, admin: true);
        var helperSession = await TestAccounts.LoginMobileAsync(client, helper);

        using var response = await TestAccounts.SendWithTokenAsync(client, HttpMethod.Post,
            $"/api/v1/admin/users/{locked.Id}/two-factor/disable", helperSession.AccessToken);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await response.ReadAsync<AdminUserDetail>()).User.TwoFactorEnabled.Should().BeFalse();
        using var old = await TestAccounts.GetWithTokenAsync(client, "/api/v1/account", oldSession.AccessToken);
        old.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        using var login = await TestAccounts.LoginAsync(client, locked.Email, locked.Password, ClientType.Mobile);
        (await login.ReadAsync<LoginResponse>()).Session.Should().NotBeNull();
        (await AuditCountAsync(helper.Id, AuditActions.AdminTwoFactorDisabled)).Should().Be(1);
        Factory.Emails.To(locked.Email).Should().Contain(m => m.Subject == "Two-step verification is off");
    }

    private static bool IsMultiFactor(string accessToken) =>
        new JsonWebToken(accessToken).Claims.Any(c => c.Type == SpacecraftClaims.AuthenticationMethods && c.Value == SpacecraftClaims.MultiFactor);

    private static Task<HttpResponseMessage> Enable(HttpClient client, string token, string code) =>
        TestAccounts.SendWithTokenAsync(client, HttpMethod.Post, "/api/v1/account/two-factor/enable", token, new EnableTwoFactorRequest(code, ClientType.Mobile));

    private static Task<HttpResponseMessage> Disable(HttpClient client, string token, string password, string code) =>
        TestAccounts.SendWithTokenAsync(client, HttpMethod.Post, "/api/v1/account/two-factor/disable", token, new DisableTwoFactorRequest(password, code));

    private static async Task<TwoFactorChallenge> PasswordStepAsync(HttpClient client, TestAccount account)
    {
        using var response = await TestAccounts.LoginAsync(client, account.Email, account.Password, ClientType.Mobile);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await response.ReadAsync<LoginResponse>();
        body.Session.Should().BeNull("a code is still needed");
        return body.TwoFactor!;
    }

    private static Task<HttpResponseMessage> SecondStepAsync(HttpClient client, string challengeToken, string code) =>
        TestAccounts.SendWithTokenAsync(client, HttpMethod.Post, "/api/v1/auth/login/two-factor", challengeToken, new TwoFactorLoginRequest(code, ClientType.Mobile));

    private async Task<(TestAccount Admin, byte[] Key)> AdminWithTwoFactorAsync(bool mustChangePassword = false)
    {
        var (admin, key, _) = await AdminWithTwoFactorAndCodesAsync(mustChangePassword);
        return (admin, key);
    }

    /// <summary>An admin who already turned two-step verification on, set up directly so the test has both codes to spend.</summary>
    private async Task<(TestAccount Admin, byte[] Key, IReadOnlyList<string> Codes)> AdminWithTwoFactorAndCodesAsync(bool mustChangePassword = false)
    {
        var admin = await TestAccounts.CreateAsync(Factory, admin: true, mustChangePassword: mustChangePassword);
        await using var scope = Factory.Services.CreateAsyncScope();
        var context = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var protector = scope.ServiceProvider.GetRequiredService<TotpSecretProtector>();
        var key = Totp.NewSecret();
        var user = await context.Users.SingleAsync(u => u.Id == admin.Id, _ct);
        user.TotpSecret = protector.Protect(admin.Id, key);
        user.TotpEnabledAt = DateTimeOffset.UtcNow;
        user.TwoFactorEnabled = true;
        var (codes, entities) = TwoFactorRecoveryCode.NewSet(admin.Id, DateTimeOffset.UtcNow);
        context.TwoFactorRecoveryCodes.AddRange(entities);
        await context.SaveChangesAsync(_ct);
        return (admin, key, codes);
    }

    private async Task<int> AuditCountAsync(Guid userId, string action)
    {
        await using var scope = Factory.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<AppDbContext>().AuditLogs
            .CountAsync(a => a.ActorUserId == userId && a.Action == action, _ct);
    }

    private static byte[] DecodeBase32(string grouped)
    {
        const string alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
        var text = grouped.Replace(" ", string.Empty, StringComparison.Ordinal);
        var bytes = new List<byte>();
        int buffer = 0, bits = 0;
        foreach (var c in text)
        {
            buffer = (buffer << 5) | alphabet.IndexOf(c, StringComparison.Ordinal);
            bits += 5;
            if (bits >= 8)
            {
                bytes.Add((byte)(buffer >> (bits - 8)));
                bits -= 8;
            }
        }

        return [.. bytes];
    }
}
