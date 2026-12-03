using System.Net.Mail;
using Microsoft.Extensions.Options;

namespace Spacecraft.Api.Configuration;

/// <summary>
/// Who is responsible for the personal information Spacecraft processes, shown in the privacy notice (POPIA section 18,
/// ADR-104). The owner supplies these; until then they are placeholders, which only Development and Testing accept.
/// </summary>
public sealed class LegalSettings
{
    public const string Section = "Legal";

    public LegalParty ResponsibleParty { get; init; } = new();

    public LegalParty InformationOfficer { get; init; } = new();

    /// <summary>True while any value is still a placeholder ("[...]") or empty.</summary>
    public bool HasPlaceholders =>
        IsPlaceholder(ResponsibleParty.Name) || IsPlaceholder(ResponsibleParty.Address) || IsPlaceholder(ResponsibleParty.Email)
        || IsPlaceholder(InformationOfficer.Name) || IsPlaceholder(InformationOfficer.Email);

    internal static bool IsPlaceholder(string? value) =>
        string.IsNullOrWhiteSpace(value) || (value.TrimStart().StartsWith('[') && value.TrimEnd().EndsWith(']'));
}

public sealed class LegalParty
{
    public string Name { get; init; } = string.Empty;

    /// <summary>Postal address; the Information Officer may leave it empty (the responsible party's applies).</summary>
    public string? Address { get; init; }

    public string Email { get; init; } = string.Empty;
}

/// <summary>Placeholders are fine while developing; a production start fails until the owner's details are set.</summary>
internal sealed class LegalSettingsValidator(bool allowPlaceholders) : IValidateOptions<LegalSettings>
{
    public ValidateOptionsResult Validate(string? name, LegalSettings options)
    {
        if (options.HasPlaceholders)
        {
            return allowPlaceholders
                ? ValidateOptionsResult.Success
                : ValidateOptionsResult.Fail(
                    "Legal:ResponsibleParty (Name, Address, Email) and Legal:InformationOfficer (Name, Email) must be set before " +
                    "running outside Development: the privacy notice must name them (POPIA section 18).");
        }

        foreach (var email in new[] { options.ResponsibleParty.Email, options.InformationOfficer.Email })
        {
            if (!MailAddress.TryCreate(email, out var parsed) || parsed.Address != email.Trim())
            {
                return ValidateOptionsResult.Fail("Legal contact emails must be plain email addresses.");
            }
        }

        return ValidateOptionsResult.Success;
    }
}
