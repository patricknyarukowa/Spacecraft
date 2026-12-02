using System.Net;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Application.Auth;
using Spacecraft.Domain.Auth;
using Spacecraft.Domain.Users;
using Spacecraft.Infrastructure.Identity;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Api.IntegrationTests.Auth;

[Collection(DatabaseTests.Name)]
public sealed class AdminSeedingAndRateLimitTests(SqlServerFixture db)
{
    private const string SeedPassword = "seeded admin passphrase";

    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    [Fact]
    public async Task Seeding_creates_one_admin_who_must_change_the_password_and_is_idempotent()
    {
        await db.ResetAsync();
        var email = TestAccounts.NewEmail();

        await using (var first = WithSeed(email))
        {
            _ = first.Server; // starting the host runs the seeder
            await using var scope = first.Services.CreateAsyncScope();
            var users = scope.ServiceProvider.GetRequiredService<UserManager<AppUser>>();
            var admin = await users.FindByEmailAsync(email);
            admin.Should().NotBeNull();
            admin!.MustChangePassword.Should().BeTrue();
            admin.EmailConfirmed.Should().BeTrue();
            (await users.GetRolesAsync(admin)).Should().BeEquivalentTo([RoleNames.User, RoleNames.Admin]);

            using var login = await TestAccounts.LoginAsync(first.CreateClient(), email, SeedPassword, ClientType.Web);
            (await login.ReadAsync<LoginResponse>()).PasswordChange.Should().NotBeNull("the seeded password only allows a password change");
        }

        await using (var second = WithSeed(TestAccounts.NewEmail()))
        {
            _ = second.Server;
            await using var scope = second.Services.CreateAsyncScope();
            (await scope.ServiceProvider.GetRequiredService<AppDbContext>().Users.CountAsync(_ct))
                .Should().Be(1, "no second admin is seeded while an active admin exists");
        }
    }

    [Fact]
    public async Task Seeding_never_promotes_an_existing_account()
    {
        await db.ResetAsync();
        var squatter = await TestAccounts.CreateAsync(db.Factory);

        await using var factory = WithSeed(squatter.Email);
        _ = factory.Server;

        await using var scope = factory.Services.CreateAsyncScope();
        var users = scope.ServiceProvider.GetRequiredService<UserManager<AppUser>>();
        (await users.IsInRoleAsync((await users.FindByEmailAsync(squatter.Email))!, RoleNames.Admin)).Should().BeFalse();
    }

    [Fact]
    public async Task Login_is_rate_limited_per_ip()
    {
        await using var factory = db.Factory.WithSettings(("RateLimits:LoginPerMinutePerIp", "2"));
        var client = factory.CreateClient();

        var statuses = new List<HttpStatusCode>();
        for (var i = 0; i < 3; i++)
        {
            using var response = await TestAccounts.LoginAsync(client, TestAccounts.NewEmail(), "whatever password", ClientType.Web);
            statuses.Add(response.StatusCode);
            if (response.StatusCode == HttpStatusCode.TooManyRequests)
            {
                response.Headers.RetryAfter.Should().NotBeNull();
                (await response.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("too_many_requests");
            }
        }

        statuses.Should().Equal(HttpStatusCode.Unauthorized, HttpStatusCode.Unauthorized, HttpStatusCode.TooManyRequests);
    }

    [Fact]
    public async Task Login_is_rate_limited_per_email_across_ips()
    {
        await using var factory = db.Factory.WithSettings(("RateLimits:LoginPerMinutePerEmail", "1"));
        var client = factory.CreateClient();
        var email = TestAccounts.NewEmail();

        using var first = await TestAccounts.LoginAsync(client, email, "whatever password", ClientType.Web);
        using var second = await TestAccounts.LoginAsync(client, email, "whatever password", ClientType.Web);
        using var otherEmail = await TestAccounts.LoginAsync(client, TestAccounts.NewEmail(), "whatever password", ClientType.Web);

        first.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        second.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
        otherEmail.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    private WebApplicationFactory<Program> WithSeed(string email) =>
        db.Factory.WithSettings(
            ("Seed:Admin:Email", email),
            ("Seed:Admin:Password", SeedPassword),
            ("Seed:Admin:DisplayName", "Site Admin"));
}
