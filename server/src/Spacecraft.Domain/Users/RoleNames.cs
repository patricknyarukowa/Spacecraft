namespace Spacecraft.Domain.Users;

/// <summary>
/// Role names. Roles are a real many-to-many (UserRoles) so a future role-management UI can
/// promote users without schema changes. Role ids are fixed so migrations can seed them.
/// </summary>
public static class RoleNames
{
    public const string User = "User";
    public const string Admin = "Admin";

    public static readonly Guid UserRoleId = new("0193a4f0-0000-7000-8000-000000000001");
    public static readonly Guid AdminRoleId = new("0193a4f0-0000-7000-8000-000000000002");

    public static IReadOnlyList<string> All { get; } = [User, Admin];
}
