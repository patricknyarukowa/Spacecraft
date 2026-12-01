using Spacecraft.Domain.Users;

namespace Spacecraft.Domain.Tests.Users;

public sealed class RoleNamesTests
{
    [Fact]
    public void Role_ids_are_distinct_and_stable()
    {
        RoleNames.UserRoleId.Should().NotBe(RoleNames.AdminRoleId);
        RoleNames.UserRoleId.Should().Be(new Guid("0193a4f0-0000-7000-8000-000000000001"));
        RoleNames.AdminRoleId.Should().Be(new Guid("0193a4f0-0000-7000-8000-000000000002"));
    }

    [Fact]
    public void All_contains_exactly_user_and_admin() =>
        RoleNames.All.Should().BeEquivalentTo([RoleNames.User, RoleNames.Admin]);
}
