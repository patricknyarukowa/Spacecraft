using Spacecraft.Domain.Common;

namespace Spacecraft.Domain.Tests.Common;

public sealed class IdsTests
{
    [Fact]
    public void New_returns_version_7_guids()
    {
        var id = Ids.New();

        id.Version.Should().Be(7);
        id.Should().NotBe(Guid.Empty);
    }

    [Fact]
    public void New_ids_are_unique()
    {
        var ids = Enumerable.Range(0, 10_000).Select(_ => Ids.New()).ToList();

        ids.Should().OnlyHaveUniqueItems();
    }

    [Fact]
    public void Ids_created_later_sort_after_earlier_ones()
    {
        var earlier = Ids.New(new DateTimeOffset(2026, 1, 1, 0, 0, 0, TimeSpan.Zero));
        var later = Ids.New(new DateTimeOffset(2026, 1, 1, 0, 0, 1, TimeSpan.Zero));

        // Guid.CompareTo orders by the big-endian v7 timestamp prefix, matching index locality.
        later.CompareTo(earlier).Should().BePositive();
    }
}
