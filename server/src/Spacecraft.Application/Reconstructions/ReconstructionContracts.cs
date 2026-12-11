using FluentValidation;
using Spacecraft.Application.Catalogue;
using Spacecraft.Domain.Geometry;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Reconstructions;

namespace Spacecraft.Application.Reconstructions;

// Rooms from photos (PLAN section 15.4). Every route is owner-only: other users' rooms, photos and jobs are 404.

public static class ShapeKinds
{
    public const string Rectangle = "rectangle";
    public const string Current = "current";

    /// <summary>Right-angled walls typed one by one (ADR-120): rectangles, L-shapes, recesses and box-outs.</summary>
    public const string Walls = "walls";
}

public static class AcceptTargets
{
    /// <summary>The current-state design; refused (409) when it already has items, so the user can choose.</summary>
    public const string Current = "current";

    /// <summary>The current-state design, replacing its items (finishes are kept).</summary>
    public const string ReplaceCurrent = "replace-current";

    /// <summary>A new design called "From photos" (within the designs-per-room limit).</summary>
    public const string NewDesign = "new-design";

    public static readonly IReadOnlySet<string> All = new HashSet<string>(StringComparer.Ordinal) { Current, ReplaceCurrent, NewDesign };
}

public static class ReconstructionLimits
{
    public const int MinRoomSideMm = 1000;
    public const int MaxRoomSideMm = 30_000;
    public const int MaxShapeWalls = 64;
    public const string FromPhotosDesignName = "From photos";
}

/// <summary>
/// <c>kind</c>: <c>rectangle</c> (with <c>lengthMm</c> along the plan's x axis and <c>widthMm</c>), <c>current</c>, or
/// <c>walls</c> (with <c>walls</c>: right-angled walls counter-clockwise, which must close; their ids are w1..wN in order).
/// </summary>
public sealed record RoomShapeRequest(string Kind, int? LengthMm, int? WidthMm, IReadOnlyList<RightAngleWallRequest>? Walls = null);

/// <summary>One wall of a right-angled room: <c>heading</c> 0 = +x, 1 = +y, 2 = -x, 3 = -y.</summary>
public sealed record RightAngleWallRequest(int Heading, int LengthMm);

public sealed record PhotoAssignmentRequest(Guid PhotoId, string WallId);

/// <summary>
/// Starts a job. Each photo must belong to the room and be assigned to a wall of the target plan (the rectangle's walls
/// are w1..w4, w1 running along the x axis). <c>ceilingHeightMm</c> defaults to the room's current ceiling.
/// </summary>
public sealed record StartReconstructionRequest(RoomShapeRequest Shape, int? CeilingHeightMm, IReadOnlyList<PhotoAssignmentRequest> Photos);

public sealed record AcceptedItem(string Id, Guid CatalogueItemId);

/// <summary>
/// Accepts a proposal. <c>items</c> are the kept items, each with the proposed catalogue item or one of its
/// alternatives; <c>openingIds</c> the kept doors and windows. Refused (412) when the room changed since the job started.
/// </summary>
public sealed record AcceptReconstructionRequest(IReadOnlyList<AcceptedItem> Items, IReadOnlyList<string> OpeningIds, string Target);

public sealed record AcceptReconstructionResponse(Guid RoomId, Guid DesignId);

/// <summary>Whether rooms from photos is available (models present and verified).</summary>
public sealed record ReconstructionCapabilities(bool Enabled, int MaxPhotos);

/// <summary>
/// A job. <c>check</c> appears once the photo check has run and <c>proposal</c> once furniture was found; both are
/// cleared when the job is accepted, cancelled or expires. <c>catalogue</c> holds the items the proposal refers to.
/// Photo crops use the room's photos (<c>GET /rooms/{roomId}/photos</c>).
/// </summary>
public sealed record ReconstructionResponse(
    Guid Id,
    Guid RoomId,
    ReconstructionStatus Status,
    string? Step,
    int ProgressDone,
    int ProgressTotal,
    PhotoJobInput Input,
    CheckResult? Check,
    Proposal? Proposal,
    IReadOnlyList<CatalogueItemResponse> Catalogue,
    string? ErrorCode,
    bool CanBuild,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    DateTimeOffset? ExpiresAt);

/// <summary>A job in the room's list (no documents).</summary>
public sealed record ReconstructionSummary(
    Guid Id,
    Guid RoomId,
    ReconstructionStatus Status,
    string? Step,
    int ProgressDone,
    int ProgressTotal,
    CheckVerdict? Verdict,
    string? ErrorCode,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    DateTimeOffset? ExpiresAt);

public sealed class StartReconstructionRequestValidator : AbstractValidator<StartReconstructionRequest>
{
    public StartReconstructionRequestValidator()
    {
        RuleFor(r => r.Shape).NotNull().WithMessage("Choose the room's shape.");
        RuleFor(r => r.Shape.Kind).Must(k => k is ShapeKinds.Rectangle or ShapeKinds.Current or ShapeKinds.Walls)
            .WithMessage("Choose a rectangle, your walls or the current floor plan.").When(r => r.Shape is not null);
        RuleFor(r => r.Shape.Walls)
            .NotNull()
            .Must(w => w is { Count: >= 4 and <= ReconstructionLimits.MaxShapeWalls })
            .WithMessage($"A room needs between 4 and {ReconstructionLimits.MaxShapeWalls} walls.")
            .When(r => r.Shape?.Kind == ShapeKinds.Walls);
        RuleForEach(r => r.Shape.Walls).ChildRules(wall =>
        {
            wall.RuleFor(w => w.Heading).InclusiveBetween(0, 3);
            wall.RuleFor(w => w.LengthMm).InclusiveBetween(RoomGeometryLimits.MinWallLengthMm, ReconstructionLimits.MaxRoomSideMm)
                .WithMessage($"Each wall must be between {RoomGeometryLimits.MinWallLengthMm / 10} cm and {ReconstructionLimits.MaxRoomSideMm / 1000} m long.");
        }).When(r => r.Shape?.Kind == ShapeKinds.Walls && r.Shape.Walls is not null);
        RuleFor(r => r.Shape).Must(s => s.Walls is null)
            .WithMessage("Send walls only for a shape of kind walls.")
            .When(r => r.Shape is not null && r.Shape.Kind != ShapeKinds.Walls);
        RuleFor(r => r.Shape).Must(s => s.LengthMm is null && s.WidthMm is null)
            .WithMessage("Leave out the length and width when sending walls.")
            .When(r => r.Shape?.Kind == ShapeKinds.Walls);
        RuleFor(r => r.Shape.LengthMm).NotNull().InclusiveBetween(ReconstructionLimits.MinRoomSideMm, ReconstructionLimits.MaxRoomSideMm)
            .WithMessage($"Enter a length between {ReconstructionLimits.MinRoomSideMm / 1000} and {ReconstructionLimits.MaxRoomSideMm / 1000} m.")
            .When(r => r.Shape?.Kind == ShapeKinds.Rectangle);
        RuleFor(r => r.Shape.WidthMm).NotNull().InclusiveBetween(ReconstructionLimits.MinRoomSideMm, ReconstructionLimits.MaxRoomSideMm)
            .WithMessage($"Enter a width between {ReconstructionLimits.MinRoomSideMm / 1000} and {ReconstructionLimits.MaxRoomSideMm / 1000} m.")
            .When(r => r.Shape?.Kind == ShapeKinds.Rectangle);
        RuleFor(r => r.Shape).Must(s => s.LengthMm is null && s.WidthMm is null)
            .WithMessage("Leave out the length and width when keeping the current floor plan.")
            .When(r => r.Shape?.Kind == ShapeKinds.Current);
        RuleFor(r => r.CeilingHeightMm).InclusiveBetween(RoomGeometryLimits.MinCeilingHeightMm, RoomGeometryLimits.MaxCeilingHeightMm)
            .WithMessage($"Enter a ceiling height between {RoomGeometryLimits.MinCeilingHeightMm / 1000.0:0.0} and {RoomGeometryLimits.MaxCeilingHeightMm / 1000} m.")
            .When(r => r.CeilingHeightMm.HasValue);
        RuleFor(r => r.Photos)
            .NotNull()
            .Must(p => p is { Count: >= ReconstructionRules.MinPhotos and <= ReconstructionRules.MaxPhotos })
            .WithMessage($"Choose between {ReconstructionRules.MinPhotos} and {ReconstructionRules.MaxPhotos} photos.")
            .Must(p => p is null || p.Where(a => a is not null).Select(a => a.PhotoId).Distinct().Count() == p.Count)
            .WithMessage("Each photo may appear only once.");
        RuleForEach(r => r.Photos).ChildRules(photo =>
        {
            photo.RuleFor(p => p.PhotoId).NotEmpty();
            photo.RuleFor(p => p.WallId)
                .Must(t => t is { Length: > 0 and <= PhotoRules.WallTagMaxLength } && t.All(c => char.IsAsciiLetterLower(c) || char.IsAsciiDigit(c)))
                .WithMessage("Choose a wall for every photo.");
        }).When(r => r.Photos is not null);
    }
}

public sealed class AcceptReconstructionRequestValidator : AbstractValidator<AcceptReconstructionRequest>
{
    public AcceptReconstructionRequestValidator()
    {
        RuleFor(r => r.Target).Must(t => t is not null && AcceptTargets.All.Contains(t)).WithMessage("Choose where the furniture goes.");
        RuleFor(r => r.Items).NotNull().Must(i => i is null || i.Count <= Domain.Scenes.SceneLimits.MaxItems)
            .WithMessage($"Keep at most {Domain.Scenes.SceneLimits.MaxItems} items.")
            .Must(i => i is null || i.Where(x => x is not null).Select(x => x.Id).Distinct(StringComparer.Ordinal).Count() == i.Count)
            .WithMessage("Each item may appear only once.");
        RuleForEach(r => r.Items).ChildRules(item =>
        {
            item.RuleFor(i => i.Id).NotEmpty().MaximumLength(Domain.Scenes.SceneLimits.MaxIdLength);
            item.RuleFor(i => i.CatalogueItemId).NotEmpty();
        }).When(r => r.Items is not null);
        RuleFor(r => r.OpeningIds).NotNull().Must(o => o is null || (o.Count <= RoomGeometryLimits.MaxOpenings && o.Distinct(StringComparer.Ordinal).Count() == o.Count))
            .WithMessage("Each door or window may appear only once.");
        RuleForEach(r => r.OpeningIds).NotEmpty().MaximumLength(RoomGeometryLimits.MaxIdLength).When(r => r.OpeningIds is not null);
    }
}
