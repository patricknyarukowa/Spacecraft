using FluentValidation;
using Spacecraft.Application.Catalogue;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Scenes;

namespace Spacecraft.Application.Projects;

// Designs (PLAN section 6): the current state of a room and its proposals. Owner-only: another user's ids return 404.

/// <summary>
/// <see cref="ThumbnailUrl"/> is a signed, short-lived link to the latest render (null until the planner has made
/// one). <see cref="DuplicatedFromId"/> names the design this one was copied from, if it still exists.
/// </summary>
public sealed record DesignSummary(
    Guid Id,
    Guid RoomId,
    string Name,
    bool IsCurrentState,
    int ItemCount,
    Guid? DuplicatedFromId,
    string? ThumbnailUrl,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    string Version);

/// <summary>A blank proposal: the room as it is, default finishes, no furniture.</summary>
public sealed record CreateDesignRequest(string Name);

/// <summary>A proposal that starts as a copy of the design.</summary>
public sealed record DuplicateDesignRequest(string Name);

/// <summary>Renames a design. Honours <c>If-Match</c> when sent (412 when stale).</summary>
public sealed record UpdateDesignRequest(string Name);

public sealed class CreateDesignRequestValidator : AbstractValidator<CreateDesignRequest>
{
    public CreateDesignRequestValidator() => RuleFor(r => r.Name).ValidName(DesignRules.NameMaxLength);
}

public sealed class DuplicateDesignRequestValidator : AbstractValidator<DuplicateDesignRequest>
{
    public DuplicateDesignRequestValidator() => RuleFor(r => r.Name).ValidName(DesignRules.NameMaxLength);
}

public sealed class UpdateDesignRequestValidator : AbstractValidator<UpdateDesignRequest>
{
    public UpdateDesignRequestValidator() => RuleFor(r => r.Name).ValidName(DesignRules.NameMaxLength);
}

/// <summary>
/// A design with its scene. <see cref="Catalogue"/> lists every catalogue item the scene places, retired ones
/// included (the public catalogue hides those), so the planner can draw and check the whole design.
/// </summary>
public sealed record DesignResponse(
    Guid Id,
    Guid RoomId,
    Guid ProjectId,
    string Name,
    bool IsCurrentState,
    SceneDocument Scene,
    IReadOnlyList<CatalogueItemResponse> Catalogue,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    string Version);
