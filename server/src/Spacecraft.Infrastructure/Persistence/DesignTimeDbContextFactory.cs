using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Design;

namespace Spacecraft.Infrastructure.Persistence;

/// <summary>
/// Used only by `dotnet ef`. Generating migrations needs no database, so a placeholder is used by default.
/// Commands that do connect (database update/drop, run by scripts/dev-up.ps1 and reset-db.ps1) receive the
/// connection string through the <c>ConnectionStrings__Default</c> environment variable rather than a
/// command-line argument, so the password never appears in process listings.
/// </summary>
internal sealed class DesignTimeDbContextFactory : IDesignTimeDbContextFactory<AppDbContext>
{
    private const string Placeholder = "Server=design-time-only;Database=Spacecraft;Integrated Security=false";

    public AppDbContext CreateDbContext(string[] args)
    {
        var connectionString = Environment.GetEnvironmentVariable("ConnectionStrings__Default");
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseSqlServer(string.IsNullOrWhiteSpace(connectionString) ? Placeholder : connectionString)
            .Options;
        return new AppDbContext(options, NoCurrentUser.Instance);
    }
}
