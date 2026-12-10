using Spacecraft.Api.Common;
using Spacecraft.Api.Features.Auth;
using Spacecraft.Application.Reconstructions;
using Spacecraft.Infrastructure.Reconstructions;

namespace Spacecraft.Api.Features.Reconstructions;

/// <summary>
/// Rooms from photos (PLAN section 15.4). Every route needs a full session (the fallback policy) and resolves ids through
/// the ownership query filters, so other users' rooms and jobs are 404. Jobs describe the inside of a home, so responses
/// are never cached. Starting a job is limited per room, per user and per day inside the use case (exact across
/// instances), on top of the global per-user rate limit.
/// </summary>
public static class ReconstructionEndpoints
{
    public static RouteGroupBuilder MapReconstructionEndpoints(this RouteGroupBuilder api)
    {
        ArgumentNullException.ThrowIfNull(api);
        var rooms = api.MapGroup("/rooms").WithTags("Rooms from photos").AddEndpointFilter(AuthEndpoints.NoStore).ProducesProblem(StatusCodes.Status401Unauthorized);
        rooms.MapPost("/{roomId:guid}/reconstructions", Start).Validate<StartReconstructionRequest>()
            .Produces<ReconstructionResponse>(StatusCodes.Status202Accepted).ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status409Conflict).ProducesProblem(StatusCodes.Status429TooManyRequests);
        rooms.MapGet("/{roomId:guid}/reconstructions", List).Produces<IReadOnlyList<ReconstructionSummary>>().ProducesProblem(StatusCodes.Status404NotFound);

        var jobs = api.MapGroup("/reconstructions").WithTags("Rooms from photos").AddEndpointFilter(AuthEndpoints.NoStore).ProducesProblem(StatusCodes.Status401Unauthorized);
        jobs.MapGet("/capabilities", Capabilities).Produces<ReconstructionCapabilities>();
        jobs.MapGet("/{id:guid}", Get).Produces<ReconstructionResponse>().ProducesProblem(StatusCodes.Status404NotFound);
        jobs.MapPost("/{id:guid}/build", Build).Produces<ReconstructionResponse>()
            .ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status409Conflict);
        jobs.MapPost("/{id:guid}/cancel", Cancel).Produces<ReconstructionResponse>()
            .ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status409Conflict);
        jobs.MapPost("/{id:guid}/accept", Accept).Validate<AcceptReconstructionRequest>()
            .Produces<AcceptReconstructionResponse>().ProducesValidationProblem().ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict).ProducesProblem(StatusCodes.Status412PreconditionFailed);
        return jobs;
    }

    private static Microsoft.AspNetCore.Http.HttpResults.Ok<ReconstructionCapabilities> Capabilities(ReconstructionService service) => TypedResults.Ok(service.Capabilities());

    private static async Task<IResult> Start(Guid roomId, StartReconstructionRequest request, ReconstructionService service, CancellationToken ct) =>
        (await service.StartAsync(roomId, request, ct)).ToHttp(r => TypedResults.Accepted($"/api/v1/reconstructions/{r.Id:D}", r));

    private static async Task<IResult> List(Guid roomId, ReconstructionService service, CancellationToken ct) =>
        (await service.ListAsync(roomId, ct)).ToHttp(r => TypedResults.Ok(r));

    private static async Task<IResult> Get(Guid id, ReconstructionService service, CancellationToken ct) =>
        (await service.GetAsync(id, ct)).ToHttp(r => TypedResults.Ok(r));

    private static async Task<IResult> Build(Guid id, ReconstructionService service, CancellationToken ct) =>
        (await service.BuildAsync(id, ct)).ToHttp(r => TypedResults.Ok(r));

    private static async Task<IResult> Cancel(Guid id, ReconstructionService service, CancellationToken ct) =>
        (await service.CancelAsync(id, ct)).ToHttp(r => TypedResults.Ok(r));

    private static async Task<IResult> Accept(Guid id, AcceptReconstructionRequest request, ReconstructionService service, CancellationToken ct) =>
        (await service.AcceptAsync(id, request, ct)).ToHttp(r => TypedResults.Ok(r));
}
