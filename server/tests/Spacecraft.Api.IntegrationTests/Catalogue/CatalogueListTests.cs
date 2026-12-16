using System.Net;
using Microsoft.EntityFrameworkCore;
using Spacecraft.Api.IntegrationTests.Admin;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Api.IntegrationTests.Projects;
using Spacecraft.Application.Auth;
using Spacecraft.Application.Catalogue;
using Spacecraft.Domain.Catalogue;

namespace Spacecraft.Api.IntegrationTests.Catalogue;

/// <summary>
/// My items (ADR-129): favourites and recent items per user. The routes act only on the caller, so the security
/// question is isolation: one user's lists never show or change another's.
/// </summary>
[Collection(DatabaseTests.Name)]
public sealed class CatalogueListTests(SqlServerFixture db)
{
    private const string Lists = "/api/v1/account/catalogue-lists";

    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    private DatabaseApiFactory Factory => db.Factory;

    [Fact]
    public async Task Favourites_are_added_once_listed_newest_first_and_removed()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var (sofa, lamp) = (await AddItemAsync("Sofa"), await AddItemAsync("Lamp"));

        (await Put(user, $"/favourites/{sofa}")).Should().Be(HttpStatusCode.NoContent);
        (await Put(user, $"/favourites/{lamp}")).Should().Be(HttpStatusCode.NoContent);
        (await Put(user, $"/favourites/{sofa}")).Should().Be(HttpStatusCode.NoContent, "favouriting twice changes nothing");

        var lists = await user.GetAsync<CatalogueListsResponse>(Lists);
        lists.Favourites.Select(i => i.Id).Should().Equal(lamp, sofa);
        lists.Recent.Should().BeEmpty();

        using var removed = await user.Send(HttpMethod.Delete, $"{Lists}/favourites/{sofa}");
        removed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        using var again = await user.Send(HttpMethod.Delete, $"{Lists}/favourites/{sofa}");
        again.StatusCode.Should().Be(HttpStatusCode.NoContent, "removing one that isn't there changes nothing");
        (await user.GetAsync<CatalogueListsResponse>(Lists)).Favourites.Select(i => i.Id).Should().Equal(lamp);
    }

    [Fact]
    public async Task Unknown_and_retired_items_cannot_be_added_and_retired_ones_drop_out_of_the_lists()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var chair = await AddItemAsync("Chair");
        (await Put(user, $"/favourites/{Guid.NewGuid()}")).Should().Be(HttpStatusCode.NotFound);
        (await Put(user, $"/recent/{Guid.NewGuid()}")).Should().Be(HttpStatusCode.NotFound);

        (await Put(user, $"/favourites/{chair}")).Should().Be(HttpStatusCode.NoContent);
        (await Put(user, $"/recent/{chair}")).Should().Be(HttpStatusCode.NoContent);
        await Factory.WithDbAsync(async d =>
        {
            var item = await d.CatalogueItems.SingleAsync(i => i.Id == chair, _ct);
            item.Retire(DateTimeOffset.UtcNow);
            await d.SaveChangesAsync(_ct);
        });

        var lists = await user.GetAsync<CatalogueListsResponse>(Lists);
        lists.Favourites.Should().BeEmpty();
        lists.Recent.Should().BeEmpty();
        (await Put(user, $"/favourites/{chair}")).Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Recent_keeps_the_last_24_items_with_the_latest_first()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var items = new List<Guid>();
        for (var n = 0; n < CatalogueListRules.MaxRecent + 2; n++)
        {
            items.Add(await AddItemAsync($"Recent {n}"));
        }

        foreach (var id in items)
        {
            (await Put(user, $"/recent/{id}")).Should().Be(HttpStatusCode.NoContent);
        }

        // Using an item again moves it to the top instead of adding it twice.
        (await Put(user, $"/recent/{items[5]}")).Should().Be(HttpStatusCode.NoContent);

        var recent = (await user.GetAsync<CatalogueListsResponse>(Lists)).Recent.Select(i => i.Id).ToList();
        recent.Should().HaveCount(CatalogueListRules.MaxRecent);
        recent[0].Should().Be(items[5]);
        recent.Should().OnlyHaveUniqueItems();
        recent.Should().NotContain(items[0]).And.NotContain(items[1]).And.Contain(items[2]);
        (await RowsAsync(user.Account.Id, CatalogueListKind.Recent)).Should().Be(CatalogueListRules.MaxRecent);
    }

    [Fact]
    public async Task The_favourite_limit_is_exact_even_when_requests_arrive_together()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var filler = new List<Guid>();
        for (var n = 0; n < CatalogueListRules.MaxFavourites - 2; n++)
        {
            filler.Add(await AddItemAsync($"Filler {n}"));
        }

        await Factory.WithDbAsync(async d =>
        {
            var at = DateTimeOffset.UtcNow.AddHours(-1);
            d.CatalogueListEntries.AddRange(filler.Select(id => new CatalogueListEntry(user.Account.Id, CatalogueListKind.Favourite, id, at)));
            await d.SaveChangesAsync(_ct);
        });

        var extra = new List<Guid>();
        for (var n = 0; n < 6; n++)
        {
            extra.Add(await AddItemAsync($"Extra {n}"));
        }

        var statuses = await Task.WhenAll(extra.Select(id => Put(user, $"/favourites/{id}")));
        statuses.Count(s => s == HttpStatusCode.NoContent).Should().Be(2);
        statuses.Count(s => s == HttpStatusCode.Conflict).Should().Be(4);
        (await RowsAsync(user.Account.Id, CatalogueListKind.Favourite)).Should().Be(CatalogueListRules.MaxFavourites);
    }

    [Fact]
    public async Task The_same_item_favourited_and_used_from_several_devices_at_once_gives_one_row_each()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var bed = await AddItemAsync("Bed");

        var statuses = await Task.WhenAll(Enumerable.Range(0, 8).SelectMany(_ => new[] { Put(user, $"/favourites/{bed}"), Put(user, $"/recent/{bed}") }));

        statuses.Should().OnlyContain(s => s == HttpStatusCode.NoContent);
        (await RowsAsync(user.Account.Id, CatalogueListKind.Favourite)).Should().Be(1);
        (await RowsAsync(user.Account.Id, CatalogueListKind.Recent)).Should().Be(1);
    }

    [Fact]
    public async Task One_user_never_sees_or_changes_another_users_lists()
    {
        var owner = await ProjectTestHelpers.SignInUserAsync(Factory);
        var other = await ProjectTestHelpers.SignInUserAsync(Factory);
        var desk = await AddItemAsync("Desk");
        (await Put(owner, $"/favourites/{desk}")).Should().Be(HttpStatusCode.NoContent);
        (await Put(owner, $"/recent/{desk}")).Should().Be(HttpStatusCode.NoContent);

        var seen = await other.GetAsync<CatalogueListsResponse>(Lists);
        seen.Favourites.Should().BeEmpty();
        seen.Recent.Should().BeEmpty();

        // The other user removing the same item id only acts on their own (empty) list.
        using var removed = await other.Send(HttpMethod.Delete, $"{Lists}/favourites/{desk}");
        removed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await owner.GetAsync<CatalogueListsResponse>(Lists)).Favourites.Select(i => i.Id).Should().Equal(desk);
    }

    [Fact]
    public async Task Lists_need_a_signed_in_user()
    {
        using var client = Factory.CreateClient();
        foreach (var (method, path) in new[]
        {
            (HttpMethod.Get, Lists),
            (HttpMethod.Put, $"{Lists}/favourites/{Guid.NewGuid()}"),
            (HttpMethod.Delete, $"{Lists}/favourites/{Guid.NewGuid()}"),
            (HttpMethod.Put, $"{Lists}/recent/{Guid.NewGuid()}"),
        })
        {
            using var response = await client.SendAsync(new HttpRequestMessage(method, path), _ct);
            response.StatusCode.Should().Be(HttpStatusCode.Unauthorized, $"{method} {path}");
        }
    }

    [Fact]
    public async Task Deleting_the_account_removes_its_lists()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var rug = await AddItemAsync("Rug");
        (await Put(user, $"/favourites/{rug}")).Should().Be(HttpStatusCode.NoContent);
        (await Put(user, $"/recent/{rug}")).Should().Be(HttpStatusCode.NoContent);

        using var deleted = await user.Send(HttpMethod.Delete, "/api/v1/account", new DeleteAccountRequest(user.Account.Password));
        deleted.StatusCode.Should().Be(HttpStatusCode.Accepted);

        (await Factory.WithDbAsync(d => d.CatalogueListEntries.CountAsync(e => e.UserId == user.Account.Id, _ct))).Should().Be(0);
    }

    private static async Task<HttpStatusCode> Put(SignedIn who, string path)
    {
        using var response = await who.Send(HttpMethod.Put, Lists + path);
        return response.StatusCode;
    }

    private Task<int> RowsAsync(Guid userId, CatalogueListKind kind) =>
        Factory.WithDbAsync(d => d.CatalogueListEntries.CountAsync(e => e.UserId == userId && e.Kind == kind, _ct));

    private Task<Guid> AddItemAsync(string name) =>
        Factory.WithDbAsync(async d =>
        {
            var spec = new CatalogueItemSpec(name, CatalogueCategory.Living, 800, 600, 700, 0.5m, 2m, [], "Original", null, null);
            var item = CatalogueItem.Create(spec, DateTimeOffset.UtcNow);
            d.CatalogueItems.Add(item);
            await d.SaveChangesAsync(_ct);
            return item.Id;
        });
}
