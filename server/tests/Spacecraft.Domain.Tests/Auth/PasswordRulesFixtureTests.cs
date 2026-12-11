using System.Text.Json.Nodes;
using Spacecraft.Domain.Auth;

namespace Spacecraft.Domain.Tests.Auth;

/// <summary>
/// Runs the shared password-guidance cases (fixtures/password-checks/cases.json) that the apps' <c>passwordChecks</c>
/// also runs, so the guidance shown while typing matches what the server accepts (ADR-117).
/// </summary>
public sealed class PasswordRulesFixtureTests
{
    private static readonly Lazy<JsonArray> Cases = new(() =>
        JsonNode.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Fixtures", "password-checks-cases.json")))!["cases"]!.AsArray());

    public static TheoryData<string> Names()
    {
        var names = new TheoryData<string>();
        foreach (var c in Cases.Value)
        {
            names.Add(c!["name"]!.GetValue<string>());
        }

        return names;
    }

    [Fact]
    public void The_shared_file_has_a_meaningful_set_of_cases() => Cases.Value.Count.Should().BeGreaterThanOrEqualTo(8);

    [Theory]
    [MemberData(nameof(Names))]
    public void Agrees_with_the_shared_case(string name)
    {
        var c = Cases.Value.Single(x => x!["name"]!.GetValue<string>() == name)!;
        var password = c["password"]!.GetValue<string>();

        (password.Length >= PasswordRules.MinLength).Should().Be(c["longEnough"]!.GetValue<bool>());
        (password.Length > PasswordRules.MaxLength).Should().Be(c["tooLong"]!.GetValue<bool>());
        PasswordRules.IsPersonal(password, c["email"]?.GetValue<string>(), c["displayName"]?.GetValue<string>())
            .Should().Be(c["personal"]!.GetValue<bool>());
        Math.Max(0, PasswordRules.MinLength - password.Length).Should().Be(c["more"]!.GetValue<int>());
    }

    [Theory]
    [InlineData(0, "(12 more)")]
    [InlineData(11, "(1 more)")]
    [InlineData(40, "(1 more)")]
    public void Too_short_message_says_how_many_more_and_what_to_try(int length, string expected)
    {
        var message = PasswordRules.TooShortMessage(length);
        message.Should().Contain(expected).And.Contain(PasswordRules.Suggestion);
    }

    [Fact]
    public void Refusals_say_what_to_try_instead()
    {
        PasswordRules.BreachedMessage.Should().EndWith(PasswordRules.Suggestion);
        PasswordRules.PersonalMessage.Should().EndWith(PasswordRules.Suggestion);
    }
}
