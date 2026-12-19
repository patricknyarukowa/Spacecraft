using FluentValidation;
using Spacecraft.Domain.Projects;

namespace Spacecraft.Application.Projects;

// Floor plans (PLAN 19.3, 19.4; ADR-138, ADR-139). Owner-only like photos: another user's ids return 404.

/// <summary>A line on the image (pixels, before any turn) and the real length it shows.</summary>
public sealed record FloorPlanScaleDto(double AX, double AY, double BX, double BY, int LengthMm);

/// <summary>
/// Replaces the plan's settings and draft. <c>scale</c> null clears it. Send the version from the last response as
/// <c>If-Match</c>.
/// </summary>
public sealed record UpdateFloorPlanRequest(FloorPlanScaleDto? Scale, int Rotation, int FloorLevel, FloorPlanDraft Draft);

/// <summary>
/// URLs are signed and short-lived (<c>urlsExpireAt</c>), like photo URLs; fetch the plan again for fresh ones.
/// <c>mmPerPixel</c> is null until the scale is set. <c>roomCount</c> is how many rooms were created from it.
/// </summary>
public sealed record FloorPlanResponse(
    Guid Id,
    Guid ProjectId,
    string OriginalFileName,
    long SizeBytes,
    int Width,
    int Height,
    FloorPlanScaleDto? Scale,
    double? MmPerPixel,
    int Rotation,
    int FloorLevel,
    FloorPlanDraft Draft,
    int RoomCount,
    DateTimeOffset UploadedAt,
    DateTimeOffset UpdatedAt,
    string Url,
    string ThumbnailUrl,
    DateTimeOffset UrlsExpireAt,
    string Version);

/// <summary>
/// Rooms found on the plan by Find rooms (PLAN 22.2, ADR-152, ADR-153), as draft rooms marked <c>suggested</c>, with
/// how many doors, windows and passages they carry. Nothing is saved: merge them into the draft and save it with
/// <c>PUT /floor-plans/{id}</c>. An empty list means nothing was found.
/// </summary>
public sealed record FindRoomsResponse(IReadOnlyList<TracedRoomDraft> Rooms, int Doors, int Windows, int Passages);

public sealed class UpdateFloorPlanRequestValidator : AbstractValidator<UpdateFloorPlanRequest>
{
    public UpdateFloorPlanRequestValidator()
    {
        RuleFor(r => r.Rotation).Must(FloorPlanRules.IsRotation).WithMessage("A plan turns in quarter turns: 0, 90, 180 or 270.");
        RuleFor(r => r.FloorLevel).InclusiveBetween(RoomRules.MinFloorLevel, RoomRules.MaxFloorLevel);
        RuleFor(r => r.Draft).NotNull().WithMessage("Send the draft, even when it has no rooms.");

        // The scale's and draft's checks depend on the image's size, so the service runs them.
    }
}
