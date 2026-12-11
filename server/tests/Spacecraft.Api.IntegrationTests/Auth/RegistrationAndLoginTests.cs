using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.JsonWebTokens;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Application.Auth;
using Spacecraft.Domain.Auth;
using Spacecraft.Domain.Users;
using Spacecraft.Infrastructure.Identity;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Api.IntegrationTests.Auth;

[Collection(DatabaseTests.Name)]
public sealed class RegistrationAndLoginTests(SqlServerFixture db)
{
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;
    private DatabaseApiFactory Factory => db.Factory;

    [Fact]
    public async Task Registration_requires_email_confirmation_before_sign_in()
    {
        var client = Factory.CreateClient();
        var email = TestAccounts.NewEmail();

        using var register = await client.PostAsJsonAsync("/api/v1/auth/register",
            new RegisterRequest(email, TestAccounts.Password, "  Ada   Lovelace ", PrivacyNotice.CurrentNoticeVersion), _ct);
        register.StatusCode.Should().Be(HttpStatusCode.Accepted);
        (await register.ReadAsync<AcceptedResponse>()).Message.Should().Be(AuthMessages.RegistrationAccepted);

        using var beforeConfirm = await TestAccounts.LoginAsync(client, email, TestAccounts.Password, ClientType.Mobile);
        beforeConfirm.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await beforeConfirm.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("email_not_confirmed");

        var link = FakeEmailSender.LinkFragment(Factory.Emails.To(email).Single());
        using var confirm = await client.PostAsJsonAsync("/api/v1/auth/confirm-email",
            new ConfirmEmailRequest(Guid.Parse(link["uid"]), link["token"]), _ct);
        confirm.StatusCode.Should().Be(HttpStatusCode.NoContent);

        using var login = await TestAccounts.LoginAsync(client, email, TestAccounts.Password, ClientType.Mobile);
        login.StatusCode.Should().Be(HttpStatusCode.OK);
        var session = (await login.ReadAsync<LoginResponse>()).Session!;
        session.User.Email.Should().Be(email);
        session.User.DisplayName.Should().Be("Ada Lovelace");
        session.User.Roles.Should().Equal(RoleNames.User);
        session.User.PrivacyNoticeVersion.Should().Be(PrivacyNotice.CurrentNoticeVersion);
        await using (var scope = Factory.Services.CreateAsyncScope())
        {
            var stored = await scope.ServiceProvider.GetRequiredService<AppDbContext>().Users.AsNoTracking().SingleAsync(u => u.Email == email, _ct);
            stored.PrivacyNoticeAcceptedAt.Should().BeCloseTo(DateTimeOffset.UtcNow, TimeSpan.FromMinutes(1));
        }

        using var account = await TestAccounts.GetWithTokenAsync(client, "/api/v1/account", session.AccessToken);
        account.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Registering_an_existing_email_looks_identical_and_notifies_the_owner()
    {
        var existing = await TestAccounts.CreateAsync(Factory);
        var client = Factory.CreateClient();

        using var fresh = await client.PostAsJsonAsync("/api/v1/auth/register",
            new RegisterRequest(TestAccounts.NewEmail(), TestAccounts.Password, "New", PrivacyNotice.CurrentNoticeVersion), _ct);
        using var duplicate = await client.PostAsJsonAsync("/api/v1/auth/register",
            new RegisterRequest(existing.Email, "a different long password", "Someone", PrivacyNotice.CurrentNoticeVersion), _ct);

        duplicate.StatusCode.Should().Be(fresh.StatusCode);
        (await duplicate.Content.ReadAsStringAsync(_ct)).Should().Be(await fresh.Content.ReadAsStringAsync(_ct));
        Factory.Emails.To(existing.Email).Should().ContainSingle(m => m.Subject.Contains("already have", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Refused_passwords_say_what_to_try_instead()
    {
        var client = Factory.CreateClient();
        var email = TestAccounts.NewEmail();
        var cases = new (string Password, string Expected)[]
        {
            ("short", PasswordRules.TooShortMessage(5)),
            (FakeBreachedPasswordChecker.BreachedPassword, PasswordRules.BreachedMessage),
            (email, PasswordRules.PersonalMessage),
        };

        foreach (var (password, expected) in cases)
        {
            using var response = await client.PostAsJsonAsync("/api/v1/auth/register", new RegisterRequest(email, password, "Name", PrivacyNotice.CurrentNoticeVersion), _ct);
            response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
            var message = (await response.ReadProblemAsync()).GetProperty("errors").GetProperty("password")[0].GetString();
            message.Should().Be(expected);
            message.Should().Contain(PasswordRules.Suggestion);
        }
    }

    [Theory]
    [InlineData("short")]
    [InlineData(FakeBreachedPasswordChecker.BreachedPassword)]
    public async Task Weak_passwords_are_rejected_for_new_and_existing_emails_alike(string password)
    {
        var existing = await TestAccounts.CreateAsync(Factory);
        var client = Factory.CreateClient();

        foreach (var email in new[] { TestAccounts.NewEmail(), existing.Email })
        {
            using var response = await client.PostAsJsonAsync("/api/v1/auth/register", new RegisterRequest(email, password, "Name", PrivacyNotice.CurrentNoticeVersion), _ct);
            response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
            (await response.ReadProblemAsync()).GetProperty("errors").TryGetProperty("password", out _).Should().BeTrue();
        }
    }

    [Fact]
    public async Task Password_equal_to_the_email_is_rejected()
    {
        var email = $"{Guid.NewGuid():N}@example.test";
        using var response = await Factory.CreateClient().PostAsJsonAsync("/api/v1/auth/register",
            new RegisterRequest(email, email, "Name", PrivacyNotice.CurrentNoticeVersion), _ct);

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task Invalid_input_returns_field_errors()
    {
        using var response = await Factory.CreateClient().PostAsJsonAsync("/api/v1/auth/register",
            new RegisterRequest("not-an-email", TestAccounts.Password, "   ", PrivacyNotice.CurrentNoticeVersion), _ct);

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        var errors = (await response.ReadProblemAsync()).GetProperty("errors");
        errors.TryGetProperty("email", out _).Should().BeTrue();
        errors.TryGetProperty("displayName", out _).Should().BeTrue();
    }

    [Fact]
    public async Task Unknown_email_and_wrong_password_get_the_same_response()
    {
        var account = await TestAccounts.CreateAsync(Factory);
        var client = Factory.CreateClient();

        using var unknown = await TestAccounts.LoginAsync(client, TestAccounts.NewEmail(), TestAccounts.Password, ClientType.Web);
        using var wrong = await TestAccounts.LoginAsync(client, account.Email, "not the right password", ClientType.Web);

        unknown.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        wrong.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        var a = await unknown.ReadProblemAsync();
        var b = await wrong.ReadProblemAsync();
        a.GetProperty("code").GetString().Should().Be("invalid_credentials");
        b.GetProperty("code").GetString().Should().Be("invalid_credentials");
        a.GetProperty("detail").GetString().Should().Be(b.GetProperty("detail").GetString());
    }

    [Fact]
    public async Task Five_failures_lock_the_account_and_lockouts_escalate()
    {
        var account = await TestAccounts.CreateAsync(Factory);
        var client = Factory.CreateClient();

        await FailLoginsAsync(client, account, LockoutPolicy.MaxFailedAttempts);
        using (var locked = await TestAccounts.LoginAsync(client, account.Email, account.Password, ClientType.Mobile))
        {
            // Even the correct password gets the generic answer while locked.
            locked.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        }

        var (end, count) = await LockoutStateAsync(account.Id);
        count.Should().Be(1);
        end.Should().BeCloseTo(DateTimeOffset.UtcNow.AddMinutes(15), TimeSpan.FromMinutes(1));

        await ExpireLockoutAsync(account.Id);
        await FailLoginsAsync(client, account, LockoutPolicy.MaxFailedAttempts);

        (end, count) = await LockoutStateAsync(account.Id);
        count.Should().Be(2);
        end.Should().BeCloseTo(DateTimeOffset.UtcNow.AddMinutes(30), TimeSpan.FromMinutes(1));

        await ExpireLockoutAsync(account.Id);
        using var success = await TestAccounts.LoginAsync(client, account.Email, account.Password, ClientType.Mobile);
        success.StatusCode.Should().Be(HttpStatusCode.OK);
        (await LockoutStateAsync(account.Id)).Count.Should().Be(0, "a successful sign-in resets the escalation");
    }

    [Fact]
    public async Task Overlapping_sign_ins_to_one_account_all_succeed()
    {
        var account = await TestAccounts.CreateAsync(Factory);

        var responses = await Task.WhenAll(Enumerable.Range(0, 8).Select(_ =>
            TestAccounts.LoginAsync(Factory.CreateClient(), account.Email, account.Password, ClientType.Mobile)));

        try
        {
            responses.Select(r => r.StatusCode).Should().AllBeEquivalentTo(HttpStatusCode.OK);
        }
        finally
        {
            foreach (var response in responses)
            {
                response.Dispose();
            }
        }
    }

    [Fact]
    public async Task Parallel_wrong_passwords_are_all_counted_and_lock_once()
    {
        var account = await TestAccounts.CreateAsync(Factory);

        var responses = await Task.WhenAll(Enumerable.Range(0, LockoutPolicy.MaxFailedAttempts).Select(_ =>
            TestAccounts.LoginAsync(Factory.CreateClient(), account.Email, "definitely wrong password", ClientType.Mobile)));
        foreach (var response in responses)
        {
            response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
            response.Dispose();
        }

        var (end, count) = await LockoutStateAsync(account.Id);
        count.Should().Be(1, "racing guesses must neither escape the lockout nor escalate it twice");
        end.Should().BeCloseTo(DateTimeOffset.UtcNow.AddMinutes(15), TimeSpan.FromMinutes(1));
    }

    [Fact]
    public async Task Deactivated_accounts_cannot_sign_in()
    {
        var account = await TestAccounts.CreateAsync(Factory, status: UserStatus.Deactivated);

        using var response = await TestAccounts.LoginAsync(Factory.CreateClient(), account.Email, account.Password, ClientType.Web);

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await response.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("account_deactivated");
    }

    [Fact]
    public async Task Access_tokens_carry_no_personal_data_and_the_expected_claims()
    {
        var account = await TestAccounts.CreateAsync(Factory, admin: true);
        var session = await TestAccounts.LoginMobileAsync(Factory.CreateClient(), account);

        var token = new JsonWebToken(session.AccessToken);
        token.Alg.Should().Be("HS256");
        token.Kid.Should().NotBeNullOrEmpty();
        token.Subject.Should().Be(account.Id.ToString("D"));
        token.Claims.Select(c => c.Type).Should().Contain(["jti", "sid", "sstamp", "iat", "nbf", "exp"]);
        token.Claims.Where(c => c.Type == "role").Select(c => c.Value).Should().BeEquivalentTo([RoleNames.User, RoleNames.Admin]);
        token.Claims.Select(c => c.Value).Should().NotContain(v => v.Contains(account.Email, StringComparison.OrdinalIgnoreCase));
        (token.ValidTo - token.ValidFrom).Should().Be(TimeSpan.FromMinutes(10));
        session.ExpiresIn.Should().Be(600);
    }

    [Fact]
    public async Task Auth_responses_are_never_cached()
    {
        var account = await TestAccounts.CreateAsync(Factory);

        using var response = await TestAccounts.LoginAsync(Factory.CreateClient(), account.Email, account.Password, ClientType.Mobile);

        response.Headers.CacheControl!.NoStore.Should().BeTrue();
    }

    [Fact]
    public async Task Resend_confirmation_only_emails_unconfirmed_accounts_but_always_answers_the_same()
    {
        var unconfirmed = await TestAccounts.CreateAsync(Factory, confirmed: false);
        var confirmed = await TestAccounts.CreateAsync(Factory);
        var client = Factory.CreateClient();

        foreach (var email in new[] { unconfirmed.Email, confirmed.Email, TestAccounts.NewEmail() })
        {
            using var response = await client.PostAsJsonAsync("/api/v1/auth/resend-confirmation", new EmailRequest(email), _ct);
            response.StatusCode.Should().Be(HttpStatusCode.Accepted);
        }

        Factory.Emails.To(unconfirmed.Email).Should().ContainSingle();
        Factory.Emails.To(confirmed.Email).Should().BeEmpty();
    }

    [Fact]
    public async Task A_tampered_confirmation_token_is_rejected()
    {
        var account = await TestAccounts.CreateAsync(Factory, confirmed: false);

        using var response = await Factory.CreateClient().PostAsJsonAsync("/api/v1/auth/confirm-email",
            new ConfirmEmailRequest(account.Id, "CfDJ8-not-a-real-token"), _ct);

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await response.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("invalid_link");
    }

    private static async Task FailLoginsAsync(HttpClient client, TestAccount account, int times)
    {
        for (var i = 0; i < times; i++)
        {
            using var response = await TestAccounts.LoginAsync(client, account.Email, "definitely wrong password", ClientType.Mobile);
            response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        }
    }

    private async Task<(DateTimeOffset? End, int Count)> LockoutStateAsync(Guid userId)
    {
        await using var scope = Factory.Services.CreateAsyncScope();
        var user = await scope.ServiceProvider.GetRequiredService<AppDbContext>().Users.AsNoTracking().SingleAsync(u => u.Id == userId, _ct);
        return (user.LockoutEnd, user.ConsecutiveLockouts);
    }

    private async Task ExpireLockoutAsync(Guid userId)
    {
        await using var scope = Factory.Services.CreateAsyncScope();
        var users = scope.ServiceProvider.GetRequiredService<UserManager<AppUser>>();
        var user = await users.FindByIdAsync(userId.ToString());
        await users.SetLockoutEndDateAsync(user!, DateTimeOffset.UtcNow.AddSeconds(-1));
    }
}
