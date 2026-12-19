using Microsoft.AspNetCore.Mvc;
using Spacecraft.Api.Common;
using Spacecraft.Api.Features.Auth;
using Spacecraft.Api.Security;
using Spacecraft.Application.Common;
using Spacecraft.Application.Projects;
using Spacecraft.Domain.Geometry;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Scenes;
using Spacecraft.Infrastructure.Imaging;
using Spacecraft.Infrastructure.Projects;

namespace Spacecraft.Api.Features.Projects;

/// <summary>
/// Projects, rooms and photos (PLAN section 6). Every route needs a full session (the fallback policy), and every id is
/// resolved through the ownership query filters, so other users' resources are 404. Responses carry personal data and
/// signed photo URLs, so they are never cached.
/// </summary>
public static class ProjectEndpoints
{
    /// <summary>A room's geometry and its first design's scene in one body, with room for the rest of the request.</summary>
    private const int RoomWithDesignBytes = RoomGeometryLimits.MaxJsonBytes + SceneLimits.MaxJsonBytes + 8192;

    public static RouteGroupBuilder MapProjectEndpoints(this RouteGroupBuilder api)
    {
        ArgumentNullException.ThrowIfNull(api);
        RouteGroupBuilder Owned(string prefix, string tag) =>
            api.MapGroup(prefix).WithTags(tag).AddEndpointFilter(AuthEndpoints.NoStore).ProducesProblem(StatusCodes.Status401Unauthorized);

        var projects = Owned("/projects", "Projects");
        projects.MapGet("/", ListProjects).Validate<ProjectQuery>().Produces<PagedResponse<ProjectResponse>>();
        // A project can be created with its first room's shape and design (the room wizard, ADR-137): both documents' caps.
        projects.MapPost("/", CreateProject).Validate<CreateProjectRequest>().WithMetadata(new RequestSizeLimitAttribute(RoomWithDesignBytes))
            .Produces<ProjectResponse>(StatusCodes.Status201Created).ProducesValidationProblem().ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status413PayloadTooLarge);
        projects.MapGet("/{id:guid}", GetProject).Produces<ProjectResponse>().ProducesProblem(StatusCodes.Status404NotFound);
        projects.MapPut("/{id:guid}", UpdateProject).Validate<UpdateProjectRequest>().Produces<ProjectResponse>()
            .ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status409Conflict).ProducesProblem(StatusCodes.Status412PreconditionFailed);
        projects.MapDelete("/{id:guid}", DeleteProject).Produces(StatusCodes.Status204NoContent).ProducesProblem(StatusCodes.Status404NotFound);
        projects.MapPost("/{id:guid}/restore", RestoreProject).Produces<ProjectResponse>()
            .ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status409Conflict);
        projects.MapPut("/{id:guid}/recent-colours", UpdateRecentColours).Validate<RecentColoursRequest>().Produces<RecentColoursResponse>()
            .ProducesProblem(StatusCodes.Status404NotFound);

        projects.MapGet("/{projectId:guid}/rooms", ListRooms).WithTags("Rooms").Produces<IReadOnlyList<RoomResponse>>()
            .ProducesProblem(StatusCodes.Status404NotFound);
        projects.MapPost("/{projectId:guid}/rooms", CreateRoom).WithTags("Rooms").Validate<CreateRoomRequest>()
            .WithMetadata(new RequestSizeLimitAttribute(RoomWithDesignBytes))
            .Produces<RoomResponse>(StatusCodes.Status201Created).ProducesValidationProblem().ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict).ProducesProblem(StatusCodes.Status413PayloadTooLarge);

        // Rooms traced from a floor plan, all or none (ADR-138, ADR-139).
        projects.MapPost("/{projectId:guid}/rooms/batch", CreateRoomsBatch).WithTags("Rooms").Validate<CreateRoomsBatchRequest>()
            .WithMetadata(new RequestSizeLimitAttribute((ProjectRules.MaxRoomsPerProject * RoomGeometryLimits.MaxJsonBytes) + 8192))
            .Produces<IReadOnlyList<RoomResponse>>(StatusCodes.Status201Created).ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status409Conflict).ProducesProblem(StatusCodes.Status413PayloadTooLarge);

        projects.MapGet("/{projectId:guid}/floor-plans", ListFloorPlans).WithTags("Floor plans").Produces<IReadOnlyList<FloorPlanResponse>>()
            .ProducesProblem(StatusCodes.Status404NotFound);
        projects.MapPost("/{projectId:guid}/floor-plans", UploadFloorPlan).WithTags("Floor plans").AsUpload(MagickImageProcessor.MaxInputBytes)
            .Produces<FloorPlanResponse>(StatusCodes.Status201Created).ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status409Conflict);

        var plans = Owned("/floor-plans", "Floor plans");
        plans.MapGet("/{id:guid}", GetFloorPlan).Produces<FloorPlanResponse>().ProducesProblem(StatusCodes.Status404NotFound);

        // The draft is capped at 64 KB (PLAN 19.4); refuse bigger bodies before binding them.
        plans.MapPut("/{id:guid}", UpdateFloorPlan).Validate<UpdateFloorPlanRequest>()
            .WithMetadata(new RequestSizeLimitAttribute(FloorPlanDraft.MaxJsonBytes + 4096))
            .Produces<FloorPlanResponse>().ProducesValidationProblem().ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status412PreconditionFailed).ProducesProblem(StatusCodes.Status413PayloadTooLarge)
            .ProducesProblem(StatusCodes.Status428PreconditionRequired);
        // Find rooms (PLAN 22.2): reads the stored image on this server and returns suggestions without saving; no body.
        plans.MapPost("/{id:guid}/find-rooms", FindRooms).RequireRateLimiting(RateLimitPolicies.FindRooms)
            .WithMetadata(new RequestSizeLimitAttribute(1024))
            .Produces<FindRoomsResponse>().ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);
        plans.MapDelete("/{id:guid}", DeleteFloorPlan).Produces(StatusCodes.Status204NoContent).ProducesProblem(StatusCodes.Status404NotFound);
        projects.MapPut("/{projectId:guid}/rooms/order", ReorderRooms).WithTags("Rooms").Validate<ReorderRoomsRequest>()
            .Produces<IReadOnlyList<RoomResponse>>().ProducesProblem(StatusCodes.Status404NotFound);

        var rooms = Owned("/rooms", "Rooms");
        rooms.MapGet("/{id:guid}", GetRoom).Produces<RoomResponse>().ProducesProblem(StatusCodes.Status404NotFound);
        rooms.MapPatch("/{id:guid}", UpdateRoom).Validate<UpdateRoomRequest>().Produces<RoomResponse>()
            .ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status412PreconditionFailed);
        rooms.MapDelete("/{id:guid}", DeleteRoom).Produces(StatusCodes.Status204NoContent).ProducesProblem(StatusCodes.Status404NotFound);

        // The geometry document is capped at 64 KB (PLAN section 5.2); refuse bigger bodies before binding them.
        rooms.MapPut("/{id:guid}/geometry", UpdateGeometry).WithMetadata(new RequestSizeLimitAttribute(RoomGeometryLimits.MaxJsonBytes + 4096))
            .Produces<RoomResponse>().ProducesValidationProblem().ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status412PreconditionFailed).ProducesProblem(StatusCodes.Status413PayloadTooLarge)
            .ProducesProblem(StatusCodes.Status428PreconditionRequired);
        rooms.MapGet("/{roomId:guid}/wall-textures", ListWallTextures).WithTags("Wall textures").Produces<IReadOnlyList<WallTextureResponse>>()
            .ProducesProblem(StatusCodes.Status404NotFound);

        rooms.MapGet("/{roomId:guid}/photos", ListPhotos).WithTags("Photos").Produces<IReadOnlyList<PhotoResponse>>()
            .ProducesProblem(StatusCodes.Status404NotFound);
        rooms.MapPost("/{roomId:guid}/photos", UploadPhoto).WithTags("Photos").AsUpload(MagickImageProcessor.MaxInputBytes)
            .Produces<PhotoResponse>(StatusCodes.Status201Created).ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status409Conflict);

        var photos = Owned("/photos", "Photos");
        photos.MapGet("/{id:guid}", GetPhoto).Produces<PhotoResponse>().ProducesProblem(StatusCodes.Status404NotFound);
        photos.MapPatch("/{id:guid}", UpdatePhoto).Validate<UpdatePhotoRequest>().Produces<PhotoResponse>().ProducesProblem(StatusCodes.Status404NotFound);
        photos.MapDelete("/{id:guid}", DeletePhoto).Produces(StatusCodes.Status204NoContent).ProducesProblem(StatusCodes.Status404NotFound);

        // Rectification decodes a full photo, so it shares the upload rate limit (ADR-034).
        photos.MapPost("/{id:guid}/wall-textures", CreateWallTexture).WithTags("Wall textures").Validate<CreateWallTextureRequest>()
            .RequireRateLimiting(RateLimitPolicies.Uploads).Produces<WallTextureResponse>(StatusCodes.Status201Created)
            .ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status409Conflict).ProducesProblem(StatusCodes.Status429TooManyRequests);

        var textures = Owned("/wall-textures", "Wall textures");
        textures.MapDelete("/{id:guid}", DeleteWallTexture).Produces(StatusCodes.Status204NoContent).ProducesProblem(StatusCodes.Status404NotFound);

        rooms.MapGet("/{roomId:guid}/designs", ListDesigns).WithTags("Designs").Produces<IReadOnlyList<DesignSummary>>()
            .ProducesProblem(StatusCodes.Status404NotFound);
        rooms.MapPost("/{roomId:guid}/designs", CreateDesign).WithTags("Designs").Validate<CreateDesignRequest>()
            .Produces<DesignSummary>(StatusCodes.Status201Created).ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status409Conflict);
        var designs = Owned("/designs", "Designs");
        designs.MapGet("/{id:guid}", GetDesign).Produces<DesignResponse>().ProducesProblem(StatusCodes.Status404NotFound);
        designs.MapPatch("/{id:guid}", RenameDesign).Validate<UpdateDesignRequest>().Produces<DesignSummary>()
            .ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status412PreconditionFailed);
        designs.MapDelete("/{id:guid}", DeleteDesign).Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status409Conflict);
        designs.MapPost("/{id:guid}/duplicate", DuplicateDesign).Validate<DuplicateDesignRequest>()
            .Produces<DesignSummary>(StatusCodes.Status201Created).ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status409Conflict);

        // A render from the planner (ADR-095): small, through the image pipeline, sharing the upload rate limit.
        designs.MapPut("/{id:guid}/thumbnail", SetDesignThumbnail).AsUpload(DesignRules.MaxThumbnailBytes)
            .Produces<DesignSummary>().ProducesProblem(StatusCodes.Status404NotFound);

        // The scene document is capped at 256 KB (PLAN section 5.3); the planner autosaves here.
        designs.MapPut("/{id:guid}/scene", UpdateScene).WithMetadata(new RequestSizeLimitAttribute(SceneLimits.MaxJsonBytes + 4096))
            .Produces<DesignResponse>().ProducesValidationProblem().ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status412PreconditionFailed).ProducesProblem(StatusCodes.Status413PayloadTooLarge)
            .ProducesProblem(StatusCodes.Status428PreconditionRequired);

        // The room's shape and this design's furniture together (ADR-121): both documents, so both caps plus slack.
        designs.MapPut("/{id:guid}/room", UpdateDesignRoom).Validate<UpdateDesignRoomRequest>()
            .WithMetadata(new RequestSizeLimitAttribute(RoomGeometryLimits.MaxJsonBytes + SceneLimits.MaxJsonBytes + 8192))
            .Produces<DesignRoomResponse>().ProducesValidationProblem().ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status412PreconditionFailed).ProducesProblem(StatusCodes.Status413PayloadTooLarge)
            .ProducesProblem(StatusCodes.Status428PreconditionRequired);

        // A whole house (PLAN section 20.7, ADR-140 to ADR-145).
        projects.MapGet("/{projectId:guid}/house", GetHouse).WithTags("Houses").Produces<HouseResponse>()
            .ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status409Conflict);

        // One save for everything the editor changed: every room's geometry and scene can be in it, so up to 8 MB.
        projects.MapPut("/{projectId:guid}/house", SaveHouse).WithTags("Houses").Validate<SaveHouseRequest>()
            .WithMetadata(new RequestSizeLimitAttribute(HouseRules.MaxSaveBytes))
            .Produces<SaveHouseResponse>().ProducesValidationProblem().ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict).ProducesProblem(StatusCodes.Status412PreconditionFailed)
            .ProducesProblem(StatusCodes.Status413PayloadTooLarge);
        projects.MapPost("/{projectId:guid}/house-versions", CreateHouseVersion).WithTags("Houses").Validate<CreateHouseVersionRequest>()
            .Produces<HouseVersionSummary>(StatusCodes.Status201Created).ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict);
        var versions = Owned("/house-versions", "Houses");
        versions.MapGet("/{id:guid}", GetHouseVersion).Produces<HouseVersionResponse>().ProducesProblem(StatusCodes.Status404NotFound);
        versions.MapPatch("/{id:guid}", RenameHouseVersion).Validate<UpdateHouseVersionRequest>().Produces<HouseVersionSummary>()
            .ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status412PreconditionFailed);
        versions.MapDelete("/{id:guid}", DeleteHouseVersion).Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status409Conflict);
        versions.MapPut("/{id:guid}/thumbnail", SetHouseVersionThumbnail).AsUpload(DesignRules.MaxThumbnailBytes)
            .Produces<HouseVersionSummary>().ProducesProblem(StatusCodes.Status404NotFound);
        return projects;
    }

    // ---- Houses ----

    private static async Task<IResult> GetHouse(Guid projectId, HouseService service, CancellationToken ct) =>
        (await service.GetAsync(projectId, ct)).ToHttp(h => TypedResults.Ok(h));

    private static async Task<IResult> SaveHouse(Guid projectId, SaveHouseRequest request, HouseService service, CancellationToken ct) =>
        (await service.SaveAsync(projectId, request, ct)).ToHttp(r => TypedResults.Ok(r));

    private static async Task<IResult> CreateHouseVersion(Guid projectId, CreateHouseVersionRequest request, HouseService service, CancellationToken ct) =>
        (await service.CreateVersionAsync(projectId, request, ct)).ToHttp(v => TypedResults.Created($"/api/v1/house-versions/{v.Id}", v));

    private static async Task<IResult> GetHouseVersion(Guid id, HttpContext http, HouseService service, CancellationToken ct) =>
        (await service.GetVersionAsync(id, ct)).ToHttp(v => WithETag(http, v.Version, v));

    private static async Task<IResult> RenameHouseVersion(
        Guid id,
        UpdateHouseVersionRequest request,
        [FromHeader(Name = "If-Match")] string? ifMatch,
        HttpContext http,
        HouseService service,
        CancellationToken ct) =>
        (await service.RenameVersionAsync(id, request, ifMatch, ct)).ToHttp(v => WithETag(http, v.Version, v));

    private static async Task<IResult> DeleteHouseVersion(Guid id, HouseService service, CancellationToken ct) =>
        (await service.DeleteVersionAsync(id, ct)).ToHttp(TypedResults.NoContent);

    private static async Task<IResult> SetHouseVersionThumbnail(Guid id, IFormFile file, HouseService service, CancellationToken ct)
    {
        await using var stream = file.OpenReadStream();
        return (await service.SetThumbnailAsync(id, stream, ct)).ToHttp(v => TypedResults.Ok(v));
    }

    // ---- Projects ----

    private static async Task<IResult> ListProjects([AsParameters] ProjectQuery query, ProjectService service, CancellationToken ct) =>
        TypedResults.Ok(await service.ListAsync(query, ct));

    private static async Task<IResult> CreateProject(CreateProjectRequest request, HttpContext http, ProjectService service, CancellationToken ct) =>
        (await service.CreateAsync(request, ct)).ToHttp(p =>
        {
            http.Response.Headers.ETag = ETag(p.Version);
            return TypedResults.Created($"/api/v1/projects/{p.Id:D}", p);
        });

    private static async Task<IResult> GetProject(Guid id, HttpContext http, ProjectService service, CancellationToken ct) =>
        (await service.GetAsync(id, ct)).ToHttp(p => WithETag(http, p.Version, p));

    private static async Task<IResult> UpdateProject(
        Guid id,
        UpdateProjectRequest request,
        [FromHeader(Name = "If-Match")] string? ifMatch,
        HttpContext http,
        ProjectService service,
        CancellationToken ct) =>
        (await service.UpdateAsync(id, request, ifMatch, ct)).ToHttp(p => WithETag(http, p.Version, p));

    private static async Task<IResult> UpdateRecentColours(Guid id, RecentColoursRequest request, ProjectService service, CancellationToken ct) =>
        (await service.UpdateRecentColoursAsync(id, request, ct)).ToHttp(r => TypedResults.Ok(r));

    private static async Task<IResult> DeleteProject(Guid id, ProjectService service, CancellationToken ct) =>
        (await service.DeleteAsync(id, ct)).ToHttp(() => TypedResults.NoContent());

    private static async Task<IResult> RestoreProject(Guid id, HttpContext http, ProjectService service, CancellationToken ct) =>
        (await service.RestoreAsync(id, ct)).ToHttp(p => WithETag(http, p.Version, p));

    // ---- Rooms ----

    private static async Task<IResult> ListRooms(Guid projectId, ProjectService service, CancellationToken ct) =>
        (await service.ListRoomsAsync(projectId, ct)).ToHttp(r => TypedResults.Ok(r));

    private static async Task<IResult> CreateRoom(Guid projectId, CreateRoomRequest request, HttpContext http, ProjectService service, CancellationToken ct) =>
        (await service.CreateRoomAsync(projectId, request, ct)).ToHttp(r =>
        {
            http.Response.Headers.ETag = ETag(r.Version);
            return TypedResults.Created($"/api/v1/rooms/{r.Id:D}", r);
        });

    private static async Task<IResult> CreateRoomsBatch(Guid projectId, CreateRoomsBatchRequest request, ProjectService service, CancellationToken ct) =>
        (await service.CreateRoomsBatchAsync(projectId, request, ct)).ToHttp(r => TypedResults.Created($"/api/v1/projects/{projectId:D}/rooms", r));

    private static async Task<IResult> ReorderRooms(Guid projectId, ReorderRoomsRequest request, ProjectService service, CancellationToken ct) =>
        (await service.ReorderRoomsAsync(projectId, request, ct)).ToHttp(r => TypedResults.Ok(r));

    private static async Task<IResult> GetRoom(Guid id, HttpContext http, ProjectService service, CancellationToken ct) =>
        (await service.GetRoomAsync(id, ct)).ToHttp(r => WithETag(http, r.Version, r));

    private static async Task<IResult> UpdateRoom(
        Guid id,
        UpdateRoomRequest request,
        [FromHeader(Name = "If-Match")] string? ifMatch,
        HttpContext http,
        ProjectService service,
        CancellationToken ct) =>
        (await service.UpdateRoomAsync(id, request, ifMatch, ct)).ToHttp(r => WithETag(http, r.Version, r));

    private static async Task<IResult> UpdateGeometry(
        Guid id,
        RoomGeometry geometry,
        [FromHeader(Name = "If-Match")] string? ifMatch,
        HttpContext http,
        ProjectService service,
        CancellationToken ct) =>
        (await service.UpdateGeometryAsync(id, geometry, ifMatch, ct)).ToHttp(r => WithETag(http, r.Version, r));

    private static async Task<IResult> DeleteRoom(Guid id, ProjectService service, CancellationToken ct) =>
        (await service.DeleteRoomAsync(id, ct)).ToHttp(() => TypedResults.NoContent());

    // ---- Photos ----

    private static async Task<IResult> ListPhotos(Guid roomId, PhotoService service, CancellationToken ct) =>
        (await service.ListAsync(roomId, ct)).ToHttp(p => TypedResults.Ok(p));

    private static async Task<IResult> UploadPhoto(Guid roomId, IFormFile file, PhotoService service, CancellationToken ct)
    {
        await using var stream = file.OpenReadStream();
        return (await service.UploadAsync(roomId, stream, file.FileName, ct)).ToHttp(p => TypedResults.Created($"/api/v1/photos/{p.Id:D}", p));
    }

    private static async Task<IResult> GetPhoto(Guid id, PhotoService service, CancellationToken ct) =>
        (await service.GetAsync(id, ct)).ToHttp(p => TypedResults.Ok(p));

    private static async Task<IResult> UpdatePhoto(Guid id, UpdatePhotoRequest request, PhotoService service, CancellationToken ct) =>
        (await service.UpdateAsync(id, request, ct)).ToHttp(p => TypedResults.Ok(p));

    private static async Task<IResult> DeletePhoto(Guid id, PhotoService service, CancellationToken ct) =>
        (await service.DeleteAsync(id, ct)).ToHttp(() => TypedResults.NoContent());

    // ---- Floor plans ----

    private static async Task<IResult> ListFloorPlans(Guid projectId, FloorPlanService service, CancellationToken ct) =>
        (await service.ListAsync(projectId, ct)).ToHttp(p => TypedResults.Ok(p));

    private static async Task<IResult> UploadFloorPlan(Guid projectId, IFormFile file, FloorPlanService service, CancellationToken ct)
    {
        await using var stream = file.OpenReadStream();
        return (await service.UploadAsync(projectId, stream, file.FileName, ct)).ToHttp(p => TypedResults.Created($"/api/v1/floor-plans/{p.Id:D}", p));
    }

    private static async Task<IResult> GetFloorPlan(Guid id, HttpContext http, FloorPlanService service, CancellationToken ct) =>
        (await service.GetAsync(id, ct)).ToHttp(p => WithETag(http, p.Version, p));

    private static async Task<IResult> UpdateFloorPlan(
        Guid id,
        UpdateFloorPlanRequest request,
        [FromHeader(Name = "If-Match")] string? ifMatch,
        HttpContext http,
        FloorPlanService service,
        CancellationToken ct) =>
        (await service.UpdateAsync(id, request, ifMatch, ct)).ToHttp(p => WithETag(http, p.Version, p));

    private static async Task<IResult> FindRooms(Guid id, FloorPlanService service, CancellationToken ct) =>
        (await service.FindRoomsAsync(id, ct)).ToHttp(r => TypedResults.Ok(r));

    private static async Task<IResult> DeleteFloorPlan(Guid id, FloorPlanService service, CancellationToken ct) =>
        (await service.DeleteAsync(id, ct)).ToHttp(() => TypedResults.NoContent());

    // ---- Wall textures ----

    private static async Task<IResult> ListWallTextures(Guid roomId, WallTextureService service, CancellationToken ct) =>
        (await service.ListAsync(roomId, ct)).ToHttp(t => TypedResults.Ok(t));

    private static async Task<IResult> CreateWallTexture(Guid id, CreateWallTextureRequest request, WallTextureService service, CancellationToken ct) =>
        (await service.CreateAsync(id, request, ct)).ToHttp(t => TypedResults.Created($"/api/v1/wall-textures/{t.Id:D}", t));

    private static async Task<IResult> DeleteWallTexture(Guid id, WallTextureService service, CancellationToken ct) =>
        (await service.DeleteAsync(id, ct)).ToHttp(() => TypedResults.NoContent());

    private static string ETag(string version) => $"\"{version}\"";

    // ---- Designs ----

    private static async Task<IResult> ListDesigns(Guid roomId, DesignService service, CancellationToken ct) =>
        (await service.ListAsync(roomId, ct)).ToHttp(d => TypedResults.Ok(d));

    private static async Task<IResult> GetDesign(Guid id, HttpContext http, DesignService service, CancellationToken ct) =>
        (await service.GetAsync(id, ct)).ToHttp(d => WithETag(http, d.Version, d));

    private static async Task<IResult> CreateDesign(Guid roomId, CreateDesignRequest request, DesignService service, CancellationToken ct) =>
        (await service.CreateAsync(roomId, request, ct)).ToHttp(d => TypedResults.Created($"/api/v1/designs/{d.Id:D}", d));

    private static async Task<IResult> DuplicateDesign(Guid id, DuplicateDesignRequest request, DesignService service, CancellationToken ct) =>
        (await service.DuplicateAsync(id, request, ct)).ToHttp(d => TypedResults.Created($"/api/v1/designs/{d.Id:D}", d));

    private static async Task<IResult> RenameDesign(
        Guid id,
        UpdateDesignRequest request,
        [FromHeader(Name = "If-Match")] string? ifMatch,
        HttpContext http,
        DesignService service,
        CancellationToken ct) =>
        (await service.RenameAsync(id, request, ifMatch, ct)).ToHttp(d => WithETag(http, d.Version, d));

    private static async Task<IResult> DeleteDesign(Guid id, DesignService service, CancellationToken ct) =>
        (await service.DeleteAsync(id, ct)).ToHttp(() => TypedResults.NoContent());

    private static async Task<IResult> SetDesignThumbnail(Guid id, IFormFile file, DesignService service, CancellationToken ct)
    {
        await using var stream = file.OpenReadStream();
        return (await service.SetThumbnailAsync(id, stream, ct)).ToHttp(d => TypedResults.Ok(d));
    }

    private static async Task<IResult> UpdateDesignRoom(
        Guid id,
        UpdateDesignRoomRequest request,
        [FromHeader(Name = "If-Match")] string? ifMatch,
        HttpContext http,
        DesignService service,
        CancellationToken ct) =>
        (await service.UpdateRoomAsync(id, request, ifMatch, ct)).ToHttp(r => WithETag(http, r.Design.Version, r));

    private static async Task<IResult> UpdateScene(
        Guid id,
        SceneDocument scene,
        [FromHeader(Name = "If-Match")] string? ifMatch,
        HttpContext http,
        DesignService service,
        CancellationToken ct) =>
        (await service.UpdateSceneAsync(id, scene, ifMatch, ct)).ToHttp(d => WithETag(http, d.Version, d));

    private static Microsoft.AspNetCore.Http.HttpResults.Ok<T> WithETag<T>(HttpContext http, string version, T body)
    {
        http.Response.Headers.ETag = ETag(version);
        return TypedResults.Ok(body);
    }
}
