using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Spacecraft.Application.Common;
using Spacecraft.Application.Geometry;
using Spacecraft.Application.Projects;
using Spacecraft.Domain.Geometry;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Scenes;
using Spacecraft.Domain.Storage;
using Spacecraft.Infrastructure.Configuration;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Infrastructure.Projects;

/// <summary>
/// Projects and rooms for the signed-in user. Every read goes through the Owner and SoftDelete query filters, so another
/// user's ids (or a deleted project's) are simply not found: 404, never 403 (PLAN section 4.4). Children are created
/// only after their parent was found through the same filters, and take their owner from it.
/// </summary>
public sealed partial class ProjectService(
    AppDbContext db,
    ICurrentUser currentUser,
    IFileStorage storage,
    RoomReconstruction reconstruction,
    IOptions<StorageSettings> storageSettings,
    TimeProvider time,
    ILogger<ProjectService> logger)
{
    /// <summary>Signed photo URLs expire quickly: they grant access to the inside of someone's home (ADR-019).</summary>
    private readonly TimeSpan _readUrlLifetime = storageSettings.Value.ReadUrlLifetime;

    private static AppError ProjectNotFound => AppError.NotFound("project_not_found", "The project was not found.");

    private static AppError RoomNotFound => AppError.NotFound("room_not_found", "The room was not found.");

    private static AppError Stale => AppError.PreconditionFailed("stale_version", "This was changed somewhere else. Reload it and try again.");

    private Guid UserId => currentUser.UserId ?? throw new InvalidOperationException("Project operations need a signed-in user.");

    // ---- Projects ----

    public async Task<PagedResponse<ProjectResponse>> ListAsync(ProjectQuery query, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(query);
        var (page, pageSize, skip) = PageRules.Normalise(query.Page, query.PageSize);
        var deleted = query.Deleted == true;
        IQueryable<Project> projects;
        if (deleted)
        {
            // Recently deleted (restorable) projects only. The Owner filter still applies.
            var cutoff = time.GetUtcNow() - ProjectRules.RestoreWindow;
            projects = db.Projects.IgnoreQueryFilters([QueryFilterNames.SoftDelete]).Where(p => p.DeletedAt != null && p.DeletedAt > cutoff);
        }
        else
        {
            projects = db.Projects;
        }

        if (QueryFilters.Parse<ProjectType>(query.Type) is { } type)
        {
            projects = projects.Where(p => p.Type == type);
        }

        var search = query.Search?.Trim();
        if (!string.IsNullOrEmpty(search))
        {
            projects = projects.Where(p => p.Name.Contains(search) || (p.Description != null && p.Description.Contains(search)));
        }

        var (field, descending) = PageRules.ParseSort(query.Sort, ProjectSortField.UpdatedAt, fallbackDescending: true);
        projects = (field, descending) switch
        {
            (ProjectSortField.Name, false) => projects.OrderBy(p => p.Name).ThenBy(p => p.Id),
            (ProjectSortField.Name, true) => projects.OrderByDescending(p => p.Name).ThenBy(p => p.Id),
            (ProjectSortField.CreatedAt, false) => projects.OrderBy(p => p.CreatedAt).ThenBy(p => p.Id),
            (ProjectSortField.CreatedAt, true) => projects.OrderByDescending(p => p.CreatedAt).ThenBy(p => p.Id),
            (_, false) => projects.OrderBy(p => p.UpdatedAt).ThenBy(p => p.Id),
            _ => projects.OrderByDescending(p => p.UpdatedAt).ThenBy(p => p.Id),
        };

        var total = await projects.CountAsync(cancellationToken);
        var rows = await Summaries(projects.Skip(skip).Take(pageSize), includeDeletedChildren: deleted).ToListAsync(cancellationToken);
        var items = new List<ProjectResponse>(rows.Count);
        foreach (var row in rows)
        {
            items.Add(await ToResponseAsync(row, cancellationToken));
        }

        return new PagedResponse<ProjectResponse>(items, page, pageSize, total);
    }

    public async Task<Result<ProjectResponse>> GetAsync(Guid id, CancellationToken cancellationToken)
    {
        var row = await Summaries(db.Projects.Where(p => p.Id == id), includeDeletedChildren: false).FirstOrDefaultAsync(cancellationToken);
        return row is null ? ProjectNotFound : await ToResponseAsync(row, cancellationToken);
    }

    /// <summary>Creates a project; a Room project gets its one room straight away (from a template or the default rectangle).</summary>
    public async Task<Result<ProjectResponse>> CreateAsync(CreateProjectRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var userId = UserId;
        var now = time.GetUtcNow();
        var project = Project.Create(userId, request.Name, request.Type, request.Description, now);
        Room? room = null;
        Design? design = null;
        if (request.Room is not null)
        {
            // The room wizard (ADR-137): the room's shape and its first design, checked like their own endpoints.
            var content = await RoomContentAsync(request.Room.Geometry, request.Room.Scene, cancellationToken);
            if (!content.IsSuccess)
            {
                return content.Error;
            }

            room = Room.Create(project, request.Room.Name ?? project.Name, floorLevel: 0, sortOrder: 0, content.Value.Geometry, templateId: null, now);
            design = Design.CreateCurrentState(room, now, content.Value.Scene);
        }
        else if (request.Type == ProjectType.Room)
        {
            var geometry = await GeometryForAsync(request.TemplateId, cancellationToken);
            if (!geometry.IsSuccess)
            {
                return geometry.Error;
            }

            room = Room.Create(project, project.Name, floorLevel: 0, sortOrder: 0, geometry.Value, request.TemplateId, now);
            design = Design.CreateCurrentState(room, now);
        }

        var outcome = await InTransactionAsync(AppLocks.Projects(userId), async ct =>
        {
            if (await db.Projects.CountAsync(ct) >= ProjectRules.MaxProjectsPerUser)
            {
                return ProjectLimit;
            }

            db.Projects.Add(project);
            if (room is not null && design is not null)
            {
                db.Rooms.Add(room);
                db.Designs.Add(design);
            }

            if (request.Ground == "sloped")
            {
                db.HouseLayouts.Add(HouseLayout.Create(project, SlopedLayout(room), now));
            }

            await db.SaveChangesAsync(ct);
            return null;
        }, cancellationToken);
        if (outcome is not null)
        {
            return outcome;
        }

        LogProjectCreated(logger, userId, project.Id, project.Type);
        return await GetAsync(project.Id, cancellationToken);
    }

    /// <summary>
    /// A house created as sloped (ADR-148): the ground floor, sized for its room if it has one, and a sloped plot with
    /// no outline yet, which the editor draws round the house when it first opens.
    /// </summary>
    private static HouseLayoutResult SlopedLayout(Room? room)
    {
        var heights = room is null ? [] : new[] { room.Geometry().CeilingHeightMm };
        var floors = new[] { new HouseFloorDocument(0, HouseRules.DefaultFloorName(0), HouseRules.DefaultFloorHeight(heights)) };
        return HouseJson.Validate(new HouseLayoutDocument(OutdoorRules.LayoutSchemaVersion, floors, [], [], OutdoorRules.EmptyPlot("sloped")));
    }

    public async Task<Result<ProjectResponse>> UpdateAsync(Guid id, UpdateProjectRequest request, string? ifMatch, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var project = await db.Projects.FirstOrDefaultAsync(p => p.Id == id, cancellationToken);
        if (project is null)
        {
            return ProjectNotFound;
        }

        if (!ApplyIfMatch(project, project.RowVersion, ifMatch))
        {
            return Stale;
        }

        var roomCount = await db.Rooms.CountAsync(r => r.ProjectId == id, cancellationToken);
        if (roomCount > ProjectRules.MaxRoomsFor(request.Type))
        {
            return AppError.Conflict("too_many_rooms_for_type", "A single-room project can have only one room. Delete the other rooms first.");
        }

        var now = time.GetUtcNow();
        var becomesRoom = project.Type == ProjectType.House && request.Type == ProjectType.Room;
        project.Update(request.Name, request.Type, request.Description, roomCount, now);
        if (!becomesRoom)
        {
            return await TrySaveAsync(cancellationToken) ? await GetAsync(id, cancellationToken) : Stale;
        }

        // A house becoming a single room: under the rooms lock, so no room or version is added meanwhile, its
        // versions' designs become the room's own designs (ADR-141).
        var strategy = db.Database.CreateExecutionStrategy();
        var error = await strategy.ExecuteAsync(async ct =>
        {
            await using var transaction = await db.Database.BeginTransactionAsync(ct);
            await AppLocks.AcquireAsync(db, AppLocks.Rooms(id), ct);
            if (await db.Rooms.CountAsync(r => r.ProjectId == id, ct) > ProjectRules.MaxRoomsFor(ProjectType.Room))
            {
                return AppError.Conflict("too_many_rooms_for_type", "A single-room project can have only one room. Delete the other rooms first.");
            }

            if (!await TrySaveAsync(ct))
            {
                return Stale;
            }

            await HouseUpgrade.DetachAsync(db, id, now, ct);
            await transaction.CommitAsync(ct);
            return null;
        }, cancellationToken);
        return error ?? await GetAsync(id, cancellationToken);
    }

    /// <summary>Soft delete: hidden at once, restorable for 30 days, then purged with its files by the maintenance job.</summary>
    /// <summary>
    /// Replaces the planner's recent colours. Last write wins without a version check: the list is a convenience,
    /// and a set-based update never conflicts with an edit of the project's details.
    /// </summary>
    public async Task<Result<RecentColoursResponse>> UpdateRecentColoursAsync(Guid id, RecentColoursRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var colours = RecentColours.Normalise(request.Colours);
        var json = RecentColours.Serialize(colours);
        var updated = await db.Projects.Where(p => p.Id == id)
            .ExecuteUpdateAsync(s => s.SetProperty(p => p.RecentColoursJson, json), cancellationToken);
        return updated == 0 ? ProjectNotFound : new RecentColoursResponse(colours);
    }

    public async Task<Result> DeleteAsync(Guid id, CancellationToken cancellationToken)
    {
        var project = await db.Projects.FirstOrDefaultAsync(p => p.Id == id, cancellationToken);
        if (project is null)
        {
            return ProjectNotFound;
        }

        project.SoftDelete(time.GetUtcNow());
        await db.SaveChangesAsync(cancellationToken);
        LogProjectDeleted(logger, UserId, id);
        return Result.Success();
    }

    public async Task<Result<ProjectResponse>> RestoreAsync(Guid id, CancellationToken cancellationToken)
    {
        var userId = UserId;
        var outcome = await InTransactionAsync(AppLocks.Projects(userId), async ct =>
        {
            var project = await db.Projects.IgnoreQueryFilters([QueryFilterNames.SoftDelete]).FirstOrDefaultAsync(p => p.Id == id, ct);
            if (project is null)
            {
                return ProjectNotFound;
            }

            if (!project.IsDeleted)
            {
                return null;
            }

            if (await db.Projects.CountAsync(ct) >= ProjectRules.MaxProjectsPerUser)
            {
                return ProjectLimit;
            }

            if (!project.Restore(time.GetUtcNow()))
            {
                // Past the window the purge job may already be deleting it; behave as if it is gone.
                return ProjectNotFound;
            }

            await db.SaveChangesAsync(ct);
            return null;
        }, cancellationToken);

        return outcome ?? await GetAsync(id, cancellationToken);
    }

    // ---- Rooms ----

    public async Task<Result<IReadOnlyList<RoomResponse>>> ListRoomsAsync(Guid projectId, CancellationToken cancellationToken)
    {
        if (!await db.Projects.AnyAsync(p => p.Id == projectId, cancellationToken))
        {
            return ProjectNotFound;
        }

        var rows = await RoomSummaries(db.Rooms.Where(r => r.ProjectId == projectId)
                .OrderBy(r => r.FloorLevel).ThenBy(r => r.SortOrder).ThenBy(r => r.Id))
            .ToListAsync(cancellationToken);
        var items = new List<RoomResponse>(rows.Count);
        foreach (var row in rows)
        {
            items.Add(await ToResponseAsync(row, cancellationToken));
        }

        return items;
    }

    public async Task<Result<RoomResponse>> GetRoomAsync(Guid id, CancellationToken cancellationToken)
    {
        var row = await RoomSummaries(db.Rooms.Where(r => r.Id == id)).FirstOrDefaultAsync(cancellationToken);
        return row is null ? RoomNotFound : await ToResponseAsync(row, cancellationToken);
    }

    public async Task<Result<RoomResponse>> CreateRoomAsync(Guid projectId, CreateRoomRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        // Not tracked: the project row is only touched with a set-based update, so a concurrent edit of the project
        // details can never make this insert fail on the project's row version.
        var project = await db.Projects.AsNoTracking().FirstOrDefaultAsync(p => p.Id == projectId, cancellationToken);
        if (project is null)
        {
            return ProjectNotFound;
        }

        RoomGeometryResult geometry;
        SceneDocumentResult? scene = null;
        if (request.Geometry is not null)
        {
            var content = await RoomContentAsync(request.Geometry, request.Scene, cancellationToken);
            if (!content.IsSuccess)
            {
                return content.Error;
            }

            (geometry, scene) = (content.Value.Geometry, content.Value.Scene);
        }
        else
        {
            var fromTemplate = await GeometryForAsync(request.TemplateId, cancellationToken);
            if (!fromTemplate.IsSuccess)
            {
                return fromTemplate.Error;
            }

            geometry = fromTemplate.Value;
        }

        Room? room = null;
        var outcome = await InTransactionAsync(AppLocks.Rooms(projectId), async ct =>
        {
            var count = await db.Rooms.CountAsync(r => r.ProjectId == projectId, ct);
            if (count >= ProjectRules.MaxRoomsFor(project.Type))
            {
                return RoomLimit(project.Type);
            }

            var now = time.GetUtcNow();
            var nextOrder = count == 0 ? 0 : await db.Rooms.Where(r => r.ProjectId == projectId).MaxAsync(r => r.SortOrder, ct) + 1;
            room ??= Room.Create(project, request.Name, request.FloorLevel, nextOrder, geometry, request.TemplateId, now);
            db.Rooms.Add(room);
            var design = Design.CreateCurrentState(room, now, scene);
            db.Designs.Add(design);

            // In a house, the room gets its part of every version (ADR-141).
            await HouseUpgrade.ForNewRoomAsync(db, projectId, design, now, ct);
            await db.SaveChangesAsync(ct);
            await TouchProjectAsync(projectId, now, ct);
            return null;
        }, cancellationToken);

        return outcome ?? await GetRoomAsync(room!.Id, cancellationToken);
    }

    public async Task<Result<RoomResponse>> UpdateRoomAsync(Guid id, UpdateRoomRequest request, string? ifMatch, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var room = await db.Rooms.FirstOrDefaultAsync(r => r.Id == id, cancellationToken);
        if (room is null)
        {
            return RoomNotFound;
        }

        if (!ApplyIfMatch(room, room.RowVersion, ifMatch))
        {
            return Stale;
        }

        room.Rename(request.Name ?? room.Name, request.FloorLevel ?? room.FloorLevel, time.GetUtcNow());
        if (!await TrySaveAsync(cancellationToken))
        {
            return Stale;
        }

        return await GetRoomAsync(id, cancellationToken);
    }

    /// <summary>
    /// Replaces the room's geometry through the reconstruction provider (PLAN section 5.2). <c>If-Match</c> is required:
    /// geometry is edited for minutes at a time, so a blind write could silently undo work saved from another device.
    /// Photo tags on walls that no longer exist are cleared, and those walls' textures deleted, in the same transaction.
    /// </summary>
    /// <summary>
    /// Creates rooms traced from a floor plan, all or none (ADR-138, ADR-139): each with its geometry, its place on the
    /// plan and an empty Current state design. The project's room limit counts them all.
    /// </summary>
    public async Task<Result<IReadOnlyList<RoomResponse>>> CreateRoomsBatchAsync(Guid projectId, CreateRoomsBatchRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var project = await db.Projects.AsNoTracking().FirstOrDefaultAsync(p => p.Id == projectId, cancellationToken);
        if (project is null)
        {
            return ProjectNotFound;
        }

        // The Owner filter applies, so another user's plan is "not a plan of this project" too.
        if (request.FloorPlanId is { } planId && !await db.FloorPlans.AnyAsync(p => p.Id == planId && p.ProjectId == projectId, cancellationToken))
        {
            return AppError.Validation("floorPlanId", "Choose a floor plan of this project.");
        }

        var geometries = new List<RoomGeometryResult>(request.Rooms.Count);
        for (var i = 0; i < request.Rooms.Count; i++)
        {
            var reconstructed = await reconstruction.ReconstructAsync(new ManualReconstructionInput(request.Rooms[i].Geometry), cancellationToken);
            if (!reconstructed.IsSuccess)
            {
                var messages = reconstructed.Error!.FieldErrors?.Values.SelectMany(v => v).ToArray() ?? [reconstructed.Error.Message];
                return AppError.Validation(
                    new Dictionary<string, string[]> { [$"rooms[{i}].geometry"] = messages },
                    $"Room {i + 1} ({request.Rooms[i].Name}) is not a valid room.");
            }

            geometries.Add(reconstructed.Value);
        }

        var created = new List<Room>();
        var outcome = await InTransactionAsync(AppLocks.Rooms(projectId), async ct =>
        {
            var count = await db.Rooms.CountAsync(r => r.ProjectId == projectId, ct);
            if (count + request.Rooms.Count > ProjectRules.MaxRoomsFor(project.Type))
            {
                return RoomLimit(project.Type);
            }

            var now = time.GetUtcNow();
            var nextOrder = count == 0 ? 0 : await db.Rooms.Where(r => r.ProjectId == projectId).MaxAsync(r => r.SortOrder, ct) + 1;
            if (created.Count == 0)
            {
                for (var i = 0; i < request.Rooms.Count; i++)
                {
                    var traced = request.Rooms[i];
                    var room = Room.Create(project, traced.Name, request.FloorLevel, nextOrder + i, geometries[i], templateId: null, now);
                    room.PlaceOnPlan(request.FloorPlanId, traced.PlanXMm, traced.PlanYMm);
                    created.Add(room);
                }
            }

            foreach (var room in created)
            {
                db.Rooms.Add(room);
                var design = Design.CreateCurrentState(room, now);
                db.Designs.Add(design);
                await HouseUpgrade.ForNewRoomAsync(db, projectId, design, now, ct);
            }

            await db.SaveChangesAsync(ct);
            await TouchProjectAsync(projectId, now, ct);
            return null;
        }, cancellationToken);
        if (outcome is not null)
        {
            return outcome;
        }

        LogRoomsTraced(logger, project.OwnerId, projectId, created.Count);
        var ids = created.Select(r => r.Id).ToList();
        var rows = await RoomSummaries(db.Rooms.Where(r => ids.Contains(r.Id)).OrderBy(r => r.SortOrder)).ToListAsync(cancellationToken);
        var items = new List<RoomResponse>(rows.Count);
        foreach (var row in rows)
        {
            items.Add(await ToResponseAsync(row, cancellationToken));
        }

        return items;
    }

    public async Task<Result<RoomResponse>> UpdateGeometryAsync(Guid id, RoomGeometry geometry, string? ifMatch, CancellationToken cancellationToken)
    {
        var room = await db.Rooms.FirstOrDefaultAsync(r => r.Id == id, cancellationToken);
        if (room is null)
        {
            return RoomNotFound;
        }

        if (ifMatch is null)
        {
            return AppError.PreconditionRequired();
        }

        if (!ApplyIfMatch(room, room.RowVersion, ifMatch))
        {
            return Stale;
        }

        var reconstructed = await reconstruction.ReconstructAsync(new ManualReconstructionInput(geometry), cancellationToken);
        if (!reconstructed.IsSuccess)
        {
            return reconstructed.Error!;
        }

        var now = time.GetUtcNow();
        var removedWalls = room.ReplaceGeometry(reconstructed.Value, now);
        var strategy = db.Database.CreateExecutionStrategy();
        var saved = await strategy.ExecuteAsync(async ct =>
        {
            await using var transaction = await db.Database.BeginTransactionAsync(ct);
            if (!await TrySaveAsync(ct))
            {
                return false;
            }

            await RoomWalls.ClearRemovedAsync(db, id, removedWalls, now, ct);

            await TouchProjectAsync(room.ProjectId, now, ct);
            await transaction.CommitAsync(ct);
            return true;
        }, cancellationToken);

        if (!saved)
        {
            return Stale;
        }

        LogGeometrySaved(logger, room.OwnerId, id, reconstructed.Value.Geometry!.Corners.Count, removedWalls.Count);
        return await GetRoomAsync(id, cancellationToken);
    }

    /// <summary>Deletes the room and its photos; the files go to the deletion outbox in the same transaction.</summary>
    public async Task<Result> DeleteRoomAsync(Guid id, CancellationToken cancellationToken)
    {
        var room = await db.Rooms.FirstOrDefaultAsync(r => r.Id == id, cancellationToken);
        if (room is null)
        {
            return RoomNotFound;
        }

        var now = time.GetUtcNow();
        db.StorageDeletions.Add(StorageDeletion.ForPrefix(StorageKeys.RoomPrefix(room.OwnerId, room.ProjectId, room.Id), "RoomDeleted", now));
        db.Rooms.Remove(room);
        await TouchProjectAsync(room.ProjectId, now, cancellationToken);
        await db.SaveChangesAsync(cancellationToken);
        LogRoomDeleted(logger, room.OwnerId, id);
        return Result.Success();
    }

    /// <summary>Sets the order of the project's rooms. The list must contain every room exactly once.</summary>
    public async Task<Result<IReadOnlyList<RoomResponse>>> ReorderRoomsAsync(Guid projectId, ReorderRoomsRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (!await db.Projects.AnyAsync(p => p.Id == projectId, cancellationToken))
        {
            return ProjectNotFound;
        }

        var outcome = await InTransactionAsync(AppLocks.Rooms(projectId), async ct =>
        {
            var rooms = await db.Rooms.Where(r => r.ProjectId == projectId).ToListAsync(ct);
            if (rooms.Count != request.RoomIds.Count || !rooms.Select(r => r.Id).ToHashSet().SetEquals(request.RoomIds))
            {
                return AppError.Validation("roomIds", "List every room of the project exactly once.");
            }

            var now = time.GetUtcNow();
            var byId = rooms.ToDictionary(r => r.Id);
            for (var i = 0; i < request.RoomIds.Count; i++)
            {
                byId[request.RoomIds[i]].MoveTo(i, now);
            }

            await db.SaveChangesAsync(ct);
            return null;
        }, cancellationToken);

        return outcome ?? await ListRoomsAsync(projectId, cancellationToken);
    }

    // ---- Helpers ----

    private static AppError RoomLimit(ProjectType type) => type == ProjectType.Room
        ? AppError.Conflict("room_limit_reached", "A single-room project has one room. Change the project to a house to add more.")
        : AppError.Conflict("room_limit_reached", $"A project can have at most {ProjectRules.MaxRoomsPerProject} rooms.");

    private sealed record RoomContent(RoomGeometryResult Geometry, SceneDocumentResult? Scene);

    /// <summary>A room's shape through the reconstruction provider and its first scene through the catalogue check.</summary>
    private async Task<Result<RoomContent>> RoomContentAsync(RoomGeometry geometry, SceneDocument? scene, CancellationToken cancellationToken)
    {
        var reconstructed = await reconstruction.ReconstructAsync(new ManualReconstructionInput(geometry), cancellationToken);
        if (!reconstructed.IsSuccess)
        {
            return reconstructed.Error!;
        }

        if (scene is null)
        {
            return new RoomContent(reconstructed.Value, null);
        }

        var validated = await SceneCatalogue.ValidateAsync(db, scene, cancellationToken);
        return validated.IsValid ? new RoomContent(reconstructed.Value, validated) : SceneCatalogue.Invalid(validated);
    }

    private static AppError ProjectLimit =>
        AppError.Conflict("project_limit_reached", $"You can have at most {ProjectRules.MaxProjectsPerUser} projects. Delete one to add another.");

    private async Task<Result<RoomGeometryResult>> GeometryForAsync(Guid? templateId, CancellationToken cancellationToken)
    {
        if (templateId is null)
        {
            return RoomGeometryJson.Validate(RoomRules.DefaultGeometry());
        }

        var json = await db.RoomTemplates.AsNoTracking()
            .Where(t => t.Id == templateId && t.IsActive)
            .Select(t => t.GeometryJson)
            .FirstOrDefaultAsync(cancellationToken);
        if (json is null)
        {
            return AppError.Validation("templateId", "Choose one of the available room templates.");
        }

        var geometry = RoomGeometryJson.Parse(json);
        return geometry.IsValid ? geometry : throw new InvalidOperationException($"Template {templateId} has invalid stored geometry.");
    }

    /// <summary>
    /// Runs <paramref name="work"/> in a transaction holding <paramref name="lockResource"/>, through the retrying
    /// execution strategy. Entities are created by the caller before this runs, so a retry re-adds the same instances.
    /// </summary>
    private async Task<AppError?> InTransactionAsync(string lockResource, Func<CancellationToken, Task<AppError?>> work, CancellationToken cancellationToken)
    {
        var strategy = db.Database.CreateExecutionStrategy();
        return await strategy.ExecuteAsync(async ct =>
        {
            await using var transaction = await db.Database.BeginTransactionAsync(ct);
            await AppLocks.AcquireAsync(db, lockResource, ct);
            var error = await work(ct);
            if (error is null)
            {
                await transaction.CommitAsync(ct);
            }

            return error;
        }, cancellationToken);
    }

    private Task<int> TouchProjectAsync(Guid projectId, DateTimeOffset now, CancellationToken cancellationToken) =>
        db.Projects.Where(p => p.Id == projectId).ExecuteUpdateAsync(s => s.SetProperty(p => p.UpdatedAt, now), cancellationToken);

    /// <summary>Applies an optional <c>If-Match</c> version; false when it is malformed or stale.</summary>
    private bool ApplyIfMatch(object entity, byte[] current, string? ifMatch)
    {
        if (ifMatch is null)
        {
            return true;
        }

        if (!Versions.TryParse(ifMatch, out var expected) || !expected.AsSpan().SequenceEqual(current))
        {
            return false;
        }

        // The UPDATE then checks this version too, so a change that lands between the read and the save also fails.
        db.Entry(entity).Property(nameof(Project.RowVersion)).OriginalValue = expected;
        return true;
    }

    private async Task<bool> TrySaveAsync(CancellationToken cancellationToken)
    {
        try
        {
            await db.SaveChangesAsync(cancellationToken);
            return true;
        }
        catch (DbUpdateConcurrencyException)
        {
            return false;
        }
    }

    private sealed record ProjectRow(Project Project, int RoomCount, int PhotoCount, string? CoverKey);

    private sealed record RoomRow(Room Room, int PhotoCount, int DesignCount, string? CoverKey, Guid? CurrentDesignId);

    private IQueryable<ProjectRow> Summaries(IQueryable<Project> projects, bool includeDeletedChildren)
    {
        var rooms = includeDeletedChildren ? db.Rooms.IgnoreQueryFilters([QueryFilterNames.SoftDelete]) : db.Rooms;
        var photos = includeDeletedChildren ? db.Photos.IgnoreQueryFilters([QueryFilterNames.SoftDelete]) : db.Photos;
        var designs = includeDeletedChildren ? db.Designs.IgnoreQueryFilters([QueryFilterNames.SoftDelete]) : db.Designs;
        var renders = includeDeletedChildren ? db.DesignThumbnails.IgnoreQueryFilters([QueryFilterNames.SoftDelete]) : db.DesignThumbnails;

        // The cover is the latest design render, or failing that the latest photo.
        return projects.Select(p => new ProjectRow(
            p,
            rooms.Count(r => r.ProjectId == p.Id),
            photos.Count(ph => rooms.Any(r => r.Id == ph.RoomId && r.ProjectId == p.Id)),
            renders.Where(t => designs.Any(d => d.Id == t.DesignId && rooms.Any(r => r.Id == d.RoomId && r.ProjectId == p.Id)))
                .OrderByDescending(t => t.RenderedAt).Select(t => t.StorageKey).FirstOrDefault()
            ?? photos.Where(ph => rooms.Any(r => r.Id == ph.RoomId && r.ProjectId == p.Id))
                .OrderByDescending(ph => ph.UploadedAt).Select(ph => ph.ThumbnailKey).FirstOrDefault()));
    }

    private IQueryable<RoomRow> RoomSummaries(IQueryable<Room> rooms) =>
        rooms.Select(r => new RoomRow(
            r,
            db.Photos.Count(ph => ph.RoomId == r.Id),
            db.Designs.Count(d => d.RoomId == r.Id),
            db.DesignThumbnails.Where(t => db.Designs.Any(d => d.Id == t.DesignId && d.RoomId == r.Id))
                .OrderByDescending(t => t.RenderedAt).Select(t => t.StorageKey).FirstOrDefault()
            ?? db.Photos.Where(ph => ph.RoomId == r.Id).OrderByDescending(ph => ph.UploadedAt).Select(ph => ph.ThumbnailKey).FirstOrDefault(),
            db.Designs.Where(d => d.RoomId == r.Id && d.IsCurrentState).Select(d => (Guid?)d.Id).FirstOrDefault()));

    private async Task<ProjectResponse> ToResponseAsync(ProjectRow row, CancellationToken cancellationToken)
    {
        var p = row.Project;
        return new ProjectResponse(
            p.Id,
            p.Name,
            p.Type,
            p.Description,
            row.RoomCount,
            row.PhotoCount,
            await CoverUrlAsync(row.CoverKey, cancellationToken),
            p.CreatedAt,
            p.UpdatedAt,
            p.DeletedAt,
            RecentColours.Read(p.RecentColoursJson),
            Convert.ToBase64String(p.RowVersion));
    }

    private async Task<RoomResponse> ToResponseAsync(RoomRow row, CancellationToken cancellationToken)
    {
        var r = row.Room;
        var geometry = r.Geometry();
        return new RoomResponse(
            r.Id,
            r.ProjectId,
            r.Name,
            r.FloorLevel,
            r.SortOrder,
            geometry.CeilingHeightMm,
            geometry,
            r.TemplateId,
            row.PhotoCount,
            row.DesignCount,
            row.CurrentDesignId,
            await CoverUrlAsync(row.CoverKey, cancellationToken),
            r.CreatedAt,
            r.UpdatedAt,
            Convert.ToBase64String(r.RowVersion),
            r.PlanXMm,
            r.PlanYMm,
            r.FloorPlanId,
            r.PlanRotationDeg);
    }

    private async Task<string?> CoverUrlAsync(string? key, CancellationToken cancellationToken) =>
        key is null ? null : await storage.GetReadUrlAsync(key, _readUrlLifetime, cancellationToken);

    [LoggerMessage(EventId = 4001, EventName = "ProjectCreated", Level = LogLevel.Information, Message = "User {UserId} created project {ProjectId} ({Type}).")]
    private static partial void LogProjectCreated(ILogger logger, Guid userId, Guid projectId, ProjectType type);

    [LoggerMessage(EventId = 4002, EventName = "ProjectDeleted", Level = LogLevel.Information, Message = "User {UserId} deleted project {ProjectId} (restorable).")]
    private static partial void LogProjectDeleted(ILogger logger, Guid userId, Guid projectId);

    [LoggerMessage(EventId = 4003, EventName = "RoomDeleted", Level = LogLevel.Information, Message = "User {UserId} deleted room {RoomId}.")]
    private static partial void LogRoomDeleted(ILogger logger, Guid userId, Guid roomId);

    [LoggerMessage(EventId = 4013, EventName = "RoomGeometrySaved", Level = LogLevel.Information,
        Message = "User {UserId} saved the floor plan of room {RoomId} ({Corners} corners, {RemovedWalls} walls removed).")]
    private static partial void LogGeometrySaved(ILogger logger, Guid userId, Guid roomId, int corners, int removedWalls);

    [LoggerMessage(EventId = 4016, EventName = "RoomsTraced", Level = LogLevel.Information,
        Message = "User {UserId} created {Count} rooms traced from a floor plan in project {ProjectId}.")]
    private static partial void LogRoomsTraced(ILogger logger, Guid userId, Guid projectId, int count);
}
