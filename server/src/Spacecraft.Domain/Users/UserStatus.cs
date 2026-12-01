namespace Spacecraft.Domain.Users;

/// <summary>Account status. Deactivated users cannot sign in and hold no valid sessions.</summary>
public enum UserStatus
{
    Active = 1,
    Deactivated = 2,
}
