using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Domain.Users;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Api.IntegrationTests;

[Collection(DatabaseTests.Name)]
public sealed class MigrationTests(SqlServerFixture db)
{
    [Fact]
    public async Task All_migrations_are_applied_and_the_model_has_no_pending_changes()
    {
        await using var scope = db.Factory.Services.CreateAsyncScope();
        var context = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var ct = TestContext.Current.CancellationToken;

        (await context.Database.GetPendingMigrationsAsync(ct)).Should().BeEmpty();
        context.Database.HasPendingModelChanges().Should().BeFalse("every model change needs a migration");
    }

    [Fact]
    public async Task Roles_are_seeded_with_fixed_ids()
    {
        await using var scope = db.Factory.Services.CreateAsyncScope();
        var context = scope.ServiceProvider.GetRequiredService<AppDbContext>();

        var roles = await context.Roles.AsNoTracking()
            .ToDictionaryAsync(r => r.Name!, r => r.Id, TestContext.Current.CancellationToken);

        roles.Should().HaveCount(2);
        roles[RoleNames.User].Should().Be(RoleNames.UserRoleId);
        roles[RoleNames.Admin].Should().Be(RoleNames.AdminRoleId);
    }
}
