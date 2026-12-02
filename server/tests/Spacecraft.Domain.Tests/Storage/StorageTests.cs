using Spacecraft.Domain.Storage;

namespace Spacecraft.Domain.Tests.Storage;

public sealed class StorageTests
{
    private static readonly string Sha = new('a', 64);
    private static readonly DateTimeOffset Now = new(2026, 12, 1, 12, 0, 0, TimeSpan.Zero);

    [Theory]
    [InlineData("catalogue/0193a4f0-0000-7000-8000-000000000001/model-aaaa.glb")]
    [InlineData("users/abc/photos/x_1.webp")]
    public void Valid_keys_are_accepted(string key) => StorageKeys.IsValid(key).Should().BeTrue();

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("/etc/passwd")]
    [InlineData("../secret")]
    [InlineData("users/../../secret")]
    [InlineData("users//x")]
    [InlineData("users/x/")]
    [InlineData("Users/X")]
    [InlineData("users\\x")]
    [InlineData("users/x?y")]
    [InlineData("users/x%2f..")]
    [InlineData("c:/windows")]
    [InlineData(".hidden")]
    public void Traversal_and_odd_characters_are_rejected(string? key) => StorageKeys.IsValid(key).Should().BeFalse();

    [Fact]
    public void Overlong_keys_are_rejected() => StorageKeys.IsValid("a" + new string('b', 512)).Should().BeFalse();

    [Fact]
    public void Prefixes_must_end_with_a_slash()
    {
        StorageKeys.IsValidPrefix("users/abc/").Should().BeTrue();
        StorageKeys.IsValidPrefix("users/abc").Should().BeFalse();
        StorageKeys.IsValidPrefix("../").Should().BeFalse();
    }

    [Fact]
    public void Only_catalogue_and_template_keys_are_public()
    {
        StorageKeys.IsPublic("catalogue/x/thumb-a.webp").Should().BeTrue();
        StorageKeys.IsPublic("templates/x/thumb-a.webp").Should().BeTrue();
        StorageKeys.IsPublic("users/x/catalogue/a.webp").Should().BeFalse();
        StorageKeys.IsPublic("cataloguex/a.webp").Should().BeFalse();
    }

    [Fact]
    public void Generated_keys_are_content_hashed_and_valid()
    {
        var id = Guid.Parse("0193a4f0-0000-7000-8000-000000000001");
        var sha = "ABCDEF" + new string('0', 58);

        var model = StorageKeys.CatalogueModel(id, sha);
        var thumb = StorageKeys.CatalogueThumbnail(id, sha);
        var template = StorageKeys.TemplateThumbnail(id, sha);

        model.Should().Be($"catalogue/{id:D}/model-abcdef{new string('0', 26)}.glb");
        thumb.Should().EndWith(".webp").And.StartWith("catalogue/");
        template.Should().StartWith("templates/");
        new[] { model, thumb, template }.Should().OnlyContain(k => StorageKeys.IsValid(k));
    }

    [Theory]
    [InlineData("")]
    [InlineData("abc")]
    [InlineData("zz00000000000000000000000000000000000000000000000000000000000000")]
    public void Generated_keys_need_a_real_sha256_digest(string sha) =>
        FluentActions.Invoking(() => StorageKeys.CatalogueModel(Guid.NewGuid(), sha)).Should().Throw<ArgumentException>();

    [Fact]
    public void Deletion_entries_validate_keys_and_prefixes()
    {
        StorageDeletion.ForKey(StorageKeys.CatalogueModel(Guid.NewGuid(), Sha), "Replaced", Now).IsPrefix.Should().BeFalse();
        StorageDeletion.ForPrefix(StorageDeletion.UserPrefix(Guid.NewGuid()), "AccountDeleted", Now).IsPrefix.Should().BeTrue();

        FluentActions.Invoking(() => StorageDeletion.ForKey("../x", "Replaced", Now)).Should().Throw<ArgumentException>();
        FluentActions.Invoking(() => StorageDeletion.ForPrefix("users/abc", "x", Now)).Should().Throw<ArgumentException>();
    }

    [Fact]
    public void Failures_back_off_exponentially_up_to_six_hours_and_truncate_the_error()
    {
        var entry = StorageDeletion.ForKey("users/x/a.webp", "Replaced", Now);

        entry.RecordFailure("boom", Now);
        entry.NextAttemptAt.Should().Be(Now.AddMinutes(1));
        entry.RecordFailure("boom", Now);
        entry.NextAttemptAt.Should().Be(Now.AddMinutes(2));
        entry.RecordFailure("boom", Now);
        entry.NextAttemptAt.Should().Be(Now.AddMinutes(4));

        for (var i = 0; i < 40; i++)
        {
            entry.RecordFailure(new string('e', 5000), Now);
        }

        entry.Attempts.Should().Be(43);
        entry.NextAttemptAt.Should().Be(Now + StorageDeletion.MaxBackoff);
        entry.LastError!.Length.Should().Be(StorageDeletion.LastErrorMaxLength);
    }
}
