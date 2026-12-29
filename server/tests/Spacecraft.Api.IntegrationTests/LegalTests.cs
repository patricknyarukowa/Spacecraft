using System.Net;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.Options;
using Spacecraft.Api.Features.Legal;
using Spacecraft.Api.IntegrationTests.Infrastructure;

namespace Spacecraft.Api.IntegrationTests;

public sealed class LegalTests(ApiFactory factory) : IClassFixture<ApiFactory>
{
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    [Fact]
    public async Task Privacy_contacts_are_public_and_say_when_they_are_incomplete()
    {
        using var response = await factory.CreateClient().GetAsync("/api/v1/legal/privacy-contacts", _ct);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var contacts = await response.ReadAsync<PrivacyContactsResponse>();
        contacts.Configured.Should().BeFalse();
        contacts.ResponsibleParty.Name.Should().Be("Patrick Nyarukowa");
        contacts.InformationOfficer.Name.Should().Be("Patrick Nyarukowa");
        contacts.ResponsibleParty.Address.Should().BeEmpty();
        contacts.ResponsibleParty.Email.Should().BeEmpty();
        contacts.InformationOfficer.Email.Should().BeEmpty();
    }

    [Fact]
    public void Production_refuses_to_start_while_the_privacy_contacts_are_incomplete()
    {
        // The test host's fake vision is refused in Production too; turn the feature off so only the legal check is left.
        using var production = factory.WithSettings(("Reconstruction:Enabled", "false"), ("Reconstruction:Vision", "Onnx"))
            .WithWebHostBuilder(b => b.UseEnvironment("Production"));

        var start = () => production.CreateClient();

        start.Should().Throw<Exception>().Where(e => FlattenMessages(e).Contains("Legal:ResponsibleParty", StringComparison.Ordinal));
    }

    private static string FlattenMessages(Exception e) => e switch
    {
        AggregateException a => string.Join("\n", a.InnerExceptions.Select(FlattenMessages)),
        OptionsValidationException o => string.Join("\n", o.Failures),
        _ => e.Message + (e.InnerException is null ? string.Empty : "\n" + FlattenMessages(e.InnerException)),
    };
}
