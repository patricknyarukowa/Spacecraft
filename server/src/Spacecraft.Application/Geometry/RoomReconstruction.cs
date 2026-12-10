using Spacecraft.Application.Common;
using Spacecraft.Domain.Geometry;

namespace Spacecraft.Application.Geometry;

/// <summary>
/// What a reconstruction provider works from (PLAN section 5.2). The MVP has one kind, geometry the user drew;
/// future providers add inputs such as photos for depth estimation or an ARCore measurement session.
/// </summary>
public abstract record ReconstructionInput;

/// <summary>Geometry entered by the user in the floor-plan editor.</summary>
public sealed record ManualReconstructionInput(RoomGeometry Geometry) : ReconstructionInput;

/// <summary>
/// Produces RoomGeometry v1 for a room (CLAUDE.md section 4). Every provider returns the same validated, canonical
/// document, so the planner never cares where the geometry came from.
/// </summary>
public interface IRoomReconstructionProvider
{
    /// <summary>The value stored in <c>source.provider</c>.</summary>
    string Provider { get; }

    bool CanReconstruct(ReconstructionInput input);

    Task<Result<RoomGeometryResult>> ReconstructAsync(ReconstructionInput input, CancellationToken cancellationToken);
}

/// <summary>
/// The MVP provider: validates and normalises what the user drew. The client can't choose the provider: the source
/// is always stamped as manual, so geometry can't masquerade as measured.
/// </summary>
public sealed class ManualReconstructionProvider : IRoomReconstructionProvider
{
    public const int Version = 1;

    public string Provider => "manual";

    public bool CanReconstruct(ReconstructionInput input) => input is ManualReconstructionInput;

    public Task<Result<RoomGeometryResult>> ReconstructAsync(ReconstructionInput input, CancellationToken cancellationToken)
    {
        if (input is not ManualReconstructionInput { Geometry: { } geometry })
        {
            return Task.FromResult<Result<RoomGeometryResult>>(AppError.Validation("geometry", "A geometry document is required."));
        }

        var result = RoomGeometryJson.Validate(geometry with { Source = new GeometrySource(Provider, Version) });
        return Task.FromResult<Result<RoomGeometryResult>>(result.IsValid
            ? result
            : AppError.Validation(new Dictionary<string, string[]> { ["geometry"] = [.. result.Errors] }, "The floor plan is not valid."));
    }
}

/// <summary>Picks the provider for an input. Registered providers are tried in order.</summary>
public sealed class RoomReconstruction(IEnumerable<IRoomReconstructionProvider> providers)
{
    private readonly IReadOnlyList<IRoomReconstructionProvider> _providers = [.. providers];

    public Task<Result<RoomGeometryResult>> ReconstructAsync(ReconstructionInput input, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(input);
        var provider = _providers.FirstOrDefault(p => p.CanReconstruct(input))
            ?? throw new InvalidOperationException($"No reconstruction provider handles {input.GetType().Name}.");
        return provider.ReconstructAsync(input, cancellationToken);
    }
}

/// <summary>
/// Rooms from photos (PLAN section 15, ADR-108): the target floor plan (the user's rectangle or their kept plan) with the
/// doors and windows they kept from the photos added.
/// </summary>
public sealed record PhotoReconstructionInput(RoomGeometry Target, IReadOnlyList<GeometryOpening> AddedOpenings) : ReconstructionInput;

/// <summary>
/// Validates the target plan with the detected openings added and stamps the source as <c>photo</c>. The furniture goes
/// into a design separately; this provider only produces geometry, like every other.
/// </summary>
public sealed class PhotoReconstructionProvider : IRoomReconstructionProvider
{
    public const int Version = 1;

    public string Provider => "photo";

    public bool CanReconstruct(ReconstructionInput input) => input is PhotoReconstructionInput;

    public Task<Result<RoomGeometryResult>> ReconstructAsync(ReconstructionInput input, CancellationToken cancellationToken)
    {
        if (input is not PhotoReconstructionInput { Target: { } target, AddedOpenings: { } added })
        {
            return Task.FromResult<Result<RoomGeometryResult>>(AppError.Validation("geometry", "A geometry document is required."));
        }

        var result = RoomGeometryJson.Validate(target with { Source = new GeometrySource(Provider, Version), Openings = [.. target.Openings, .. added] });
        return Task.FromResult<Result<RoomGeometryResult>>(result.IsValid
            ? result
            : AppError.Validation(new Dictionary<string, string[]> { ["openings"] = [.. result.Errors] }, "The doors and windows don't fit the floor plan."));
    }
}
