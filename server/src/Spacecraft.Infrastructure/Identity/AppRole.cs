using Microsoft.AspNetCore.Identity;
using Spacecraft.Domain.Common;

namespace Spacecraft.Infrastructure.Identity;

public sealed class AppRole : IdentityRole<Guid>
{
    public AppRole()
    {
        Id = Ids.New();
    }

    public AppRole(string roleName) : this()
    {
        Name = roleName;
    }
}
