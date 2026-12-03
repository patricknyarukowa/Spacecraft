using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.Extensions.Options;
using Spacecraft.Api.Configuration;

namespace Spacecraft.Api.Features.Legal;

public sealed record LegalPartyResponse(string Name, string? Address, string Email);

/// <summary><see cref="Configured"/> is false while the owner's details are still placeholders (Development only).</summary>
public sealed record PrivacyContactsResponse(LegalPartyResponse ResponsibleParty, LegalPartyResponse InformationOfficer, bool Configured);

/// <summary>Public, read-only details the privacy notice must show (POPIA section 18, ADR-104).</summary>
public static class LegalEndpoints
{
    public static RouteGroupBuilder MapLegalEndpoints(this RouteGroupBuilder api)
    {
        ArgumentNullException.ThrowIfNull(api);
        var legal = api.MapGroup("/legal").WithTags("Legal");

        // Anonymous: the notice is read before signing up. Configuration only, no user data.
        legal.MapGet("/privacy-contacts", GetPrivacyContacts).AllowAnonymous();
        return legal;
    }

    private static Ok<PrivacyContactsResponse> GetPrivacyContacts(IOptions<LegalSettings> options, HttpContext http)
    {
        var legal = options.Value;
        http.Response.Headers.CacheControl = "public, max-age=300";
        return TypedResults.Ok(new PrivacyContactsResponse(
            new(legal.ResponsibleParty.Name, legal.ResponsibleParty.Address, legal.ResponsibleParty.Email),
            new(legal.InformationOfficer.Name, legal.InformationOfficer.Address, legal.InformationOfficer.Email),
            !legal.HasPlaceholders));
    }
}
