using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Design;

namespace Spacecraft.Infrastructure.Persistence;

/// <summary>
/// Used only by `dotnet ef` to build the model for migrations. The connection string is a
/// placeholder: migrations are generated offline and never connect, so no secret is needed here.
/// </summary>
internal sealed class DesignTimeDbContextFactory : IDesignTimeDbContextFactory<AppDbContext>
{
    public AppDbContext CreateDbContext(string[] args)
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseSqlServer("Server=design-time-only;Database=Spacecraft;Integrated Security=false")
            .Options;
        return new AppDbContext(options);
    }
}
