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
using Spacecraft.Infrastructure.Catalogue;
using Spacecraft.Infrastructure.Configuration;
using Spacecraft.Infrastructure.Persistence;
using Spacecraft.Infrastructure.Storage;

namespace Spacecraft.Infrastructure.Projects;

/// <summary>
/// A whole house in one editor (PLAN section 20, ADR-140 to ADR-145): the house as it opens, its versions, and the one
/// save for everything the editor changed. Every read goes through the Owner and SoftDelete filters, so another user's
/// ids are "not found". Changes to a house's rooms and versions hold the project's rooms lock, the same one adding a
/// room takes, so a room can never miss a version or a version a room.
/// </summary>
public sealed partial class HouseService(
    AppDbContext db,
    CatalogueService catalogue,
    RoomReconstruction reconstruction,
    IFileStorage storage,
    IImageProcessor images,
    IMalwareScanner scanner,
    IOptions<StorageSettings> storageSettings,
    TimeProvider time,
    ILogger<HouseService> logger)
{
    private readonly TimeSpan _readUrlLifetime = storageSettings.Value.ReadUrlLifetime;

    private static AppError ProjectNotFound => AppError.NotFound("project_not_found", "The project was not found.");

    private static AppError VersionNotFound => AppError.NotFound("house_version_not_found", "The house version was not found.");

    private static AppError RoomNotFound => AppError.NotFound("room_not_found", "A room in the save was not found in this house.");

    private static AppError DesignNotFound => AppError.NotFound("design_not_found", "A design in the save was not found in this version.");

    private static AppError NotAHouse =>
        AppError.Conflict("not_a_house", "Only a house opens in the house editor. Change the project to a house first.");

    private static AppError VersionLimit =>
        AppError.Conflict("house_version_limit_reached", $"A house can have at most {HouseRules.MaxVersions} versions. Delete one to add another.");

    private static AppError Stale(IReadOnlyList<string> parts) =>
        AppError.PreconditionFailed("stale_version", "Part of this house was saved somewhere else since you opened it. Reload it and try again.") with
        {
            Stale = parts,
        };

    // ---- Opening ----

    public async Task<Result<HouseResponse>> GetAsync(Guid projectId, CancellationToken cancellationToken)
    {
        var project = await db.Projects.AsNoTracking().FirstOrDefaultAsync(p => p.Id == projectId, cancellationToken);
        if (project is null)
        {
            return ProjectNotFound;
        }

        if (project.Type != ProjectType.House)
        {
            return NotAHouse;
        }

        await EnsureVersionsAsync(project, cancellationToken);
        return await HouseAsync(project, cancellationToken);
    }

    public async Task<Result<HouseVersionResponse>> GetVersionAsync(Guid id, CancellationToken cancellationToken)
    {
        var version = await db.HouseVersions.AsNoTracking().FirstOrDefaultAsync(v => v.Id == id, cancellationToken);
        if (version is null)
        {
            return VersionNotFound;
        }

        var designs = await db.Designs.AsNoTracking().Where(d => d.HouseVersionId == id)
            .Join(db.Rooms, d => d.RoomId, r => r.Id, (d, r) => new { Design = d, r.FloorLevel, r.SortOrder })
            .OrderBy(x => x.FloorLevel).ThenBy(x => x.SortOrder)
            .Select(x => x.Design)
            .ToListAsync(cancellationToken);
        var scenes = designs.Select(d => (Design: d, Scene: d.Scene())).ToList();
        var garden = version.Garden();
        var placed = await catalogue.ByIdsAsync(
            [.. scenes.SelectMany(s => s.Scene.Items).Concat(garden.Items).Select(i => i.CatalogueItemId).Distinct()],
            cancellationToken);
        var updated = designs.Select(d => d.UpdatedAt).Append(version.UpdatedAt).Max();
        return new HouseVersionResponse(
            version.Id,
            version.ProjectId,
            version.Name,
            version.IsCurrentState,
            version.Finishes(),
            garden,
            [.. scenes.Select(s => new HouseRoomScene(s.Design.RoomId, s.Design.Id, s.Scene, Convert.ToBase64String(s.Design.RowVersion)))],
            placed,
            version.CreatedAt,
            updated,
            Convert.ToBase64String(version.RowVersion));
    }

    /// <summary>
    /// The first time a house opens, its rooms' designs become house versions (PLAN section 20.4): the current states
    /// make the house's Current state, proposals with the same name (ignoring case and spaces at the ends) make one
    /// version, and a room with no design of that name gets a copy of its current state. A house that ends up with
    /// more than the limit keeps every version. Any design left without a version later (none should be) joins the
    /// same way. Runs under the project's rooms lock, so it happens once.
    /// </summary>
    private async Task EnsureVersionsAsync(Project project, CancellationToken cancellationToken)
    {
        var projectId = project.Id;
        var ready = await db.HouseVersions.AnyAsync(v => v.ProjectId == projectId && v.IsCurrentState, cancellationToken)
            && !await db.Designs.AnyAsync(d => d.HouseVersionId == null && db.Rooms.Any(r => r.Id == d.RoomId && r.ProjectId == projectId), cancellationToken);
        if (ready)
        {
            return;
        }

        var strategy = db.Database.CreateExecutionStrategy();
        var created = await strategy.ExecuteAsync(async ct =>
        {
            db.ChangeTracker.Clear();
            await using var transaction = await db.Database.BeginTransactionAsync(ct);
            await AppLocks.AcquireAsync(db, AppLocks.Rooms(projectId), ct);
            var count = await HouseUpgrade.RunAsync(db, project, time.GetUtcNow(), ct);
            await transaction.CommitAsync(ct);
            return count;
        }, cancellationToken);
        db.ChangeTracker.Clear();
        if (created > 0)
        {
            LogHouseUpgraded(logger, project.OwnerId, projectId, created);
        }
    }

    private async Task<HouseResponse> HouseAsync(Project project, CancellationToken cancellationToken)
    {
        var layoutRow = await db.HouseLayouts.AsNoTracking().FirstOrDefaultAsync(l => l.ProjectId == project.Id, cancellationToken);
        var rooms = await db.Rooms.AsNoTracking().Where(r => r.ProjectId == project.Id)
            .OrderBy(r => r.FloorLevel).ThenBy(r => r.SortOrder).ThenBy(r => r.Id).ToListAsync(cancellationToken);
        var geometries = rooms.ToDictionary(r => r.Id, r => r.Geometry());
        var layout = layoutRow?.Layout() ?? DefaultLayout(rooms, geometries);
        var versions = await VersionSummariesAsync(project.Id, cancellationToken);
        return new HouseResponse(
            project.Id,
            project.Name,
            layout,
            layoutRow is null ? null : Convert.ToBase64String(layoutRow.RowVersion),
            [.. rooms.Select(r => new HouseRoomResponse(
                r.Id,
                r.Name,
                r.FloorLevel,
                r.PlanXMm ?? 0,
                r.PlanYMm ?? 0,
                r.PlanRotationDeg,
                r.PlanXMm is not null && r.PlanYMm is not null,
                geometries[r.Id],
                r.FloorPlanId,
                Convert.ToBase64String(r.RowVersion)))],
            versions);
    }

    /// <summary>Until a layout is saved: every level from the lowest room (or the ground) to the highest, default names and heights.</summary>
    private static HouseLayoutDocument DefaultLayout(IReadOnlyList<Room> rooms, Dictionary<Guid, RoomGeometry> geometries)
    {
        var levels = rooms.Select(r => r.FloorLevel).Append(0).ToList();
        var floors = new List<HouseFloorDocument>();
        for (var level = levels.Min(); level <= levels.Max() && floors.Count < HouseRules.MaxFloors; level++)
        {
            var onFloor = level;
            floors.Add(new HouseFloorDocument(
                level,
                HouseRules.DefaultFloorName(level),
                HouseRules.DefaultFloorHeight(rooms.Where(r => r.FloorLevel == onFloor).Select(r => geometries[r.Id].CeilingHeightMm))));
        }

        return new HouseLayoutDocument(HouseRules.SchemaVersion, floors, [], []);
    }

    private async Task<IReadOnlyList<HouseVersionSummary>> VersionSummariesAsync(Guid projectId, CancellationToken cancellationToken)
    {
        var versions = await db.HouseVersions.AsNoTracking().Where(v => v.ProjectId == projectId)
            .OrderByDescending(v => v.IsCurrentState).ThenBy(v => v.CreatedAt).ThenBy(v => v.Id)
            .Select(v => new
            {
                Version = v,
                Thumbnail = db.HouseVersionThumbnails.Where(t => t.HouseVersionId == v.Id).Select(t => t.StorageKey).FirstOrDefault(),
            })
            .ToListAsync(cancellationToken);
        var ids = versions.Select(v => v.Version.Id).ToList();
        var designs = await db.Designs.AsNoTracking().Where(d => d.HouseVersionId != null && ids.Contains(d.HouseVersionId.Value))
            .Select(d => new { d.HouseVersionId, d.SceneJson, d.UpdatedAt })
            .ToListAsync(cancellationToken);
        var existing = ids.ToHashSet();
        var summaries = new List<HouseVersionSummary>(versions.Count);
        foreach (var row in versions)
        {
            var v = row.Version;
            var own = designs.Where(d => d.HouseVersionId == v.Id).ToList();
            summaries.Add(new HouseVersionSummary(
                v.Id,
                v.Name,
                v.IsCurrentState,
                own.Sum(d => SceneDocumentJson.Read(d.SceneJson)?.Items.Count ?? 0) + v.Garden().Items.Count,
                v.DuplicatedFromId is { } source && existing.Contains(source) ? source : null,
                row.Thumbnail is null ? null : await storage.GetReadUrlAsync(row.Thumbnail, _readUrlLifetime, cancellationToken),
                v.CreatedAt,
                own.Select(d => d.UpdatedAt).Append(v.UpdatedAt).Max(),
                Convert.ToBase64String(v.RowVersion)));
        }

        return summaries;
    }

    // ---- Saving ----

    private sealed record CheckedRoom(RoomGeometryResult Geometry, SceneDocumentResult? Scene);

    private sealed record SaveOutcome(AppError? Error, SaveHouseResponse? Response, int RemovedWalls);

    /// <summary>
    /// The one house save (PLAN section 20.7, ADR-145): the layout, the open version's outside finishes and scenes,
    /// and rooms created, changed and deleted, in one transaction. Documents are checked first (geometry through the
    /// reconstruction provider, scenes against the catalogue); then, under the project's rooms lock, every id must
    /// belong to this house (404 otherwise) and every part must be at the version it was read at (412 naming the stale
    /// parts otherwise). Each UPDATE checks its version as well, so a save landing in between fails the whole save.
    /// </summary>
    public async Task<Result<SaveHouseResponse>> SaveAsync(Guid projectId, SaveHouseRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var project = await db.Projects.AsNoTracking().FirstOrDefaultAsync(p => p.Id == projectId, cancellationToken);
        if (project is null)
        {
            return ProjectNotFound;
        }

        if (project.Type != ProjectType.House)
        {
            return NotAHouse;
        }

        await EnsureVersionsAsync(project, cancellationToken);

        // ---- The documents, before any lock ----
        var fieldErrors = new Dictionary<string, string[]>();
        HouseLayoutResult? layout = null;
        if (request.Layout is not null)
        {
            layout = HouseJson.Validate(request.Layout);
            if (!layout.IsValid)
            {
                fieldErrors["layout"] = [.. layout.Errors];
            }
        }

        HouseFinishesResult? finishes = null;
        if (request.Finishes is not null)
        {
            finishes = HouseJson.Validate(request.Finishes);
            if (!finishes.IsValid)
            {
                fieldErrors["finishes"] = [.. finishes.Errors];
            }
        }

        HouseGardenResult? garden = null;
        if (request.Garden is not null)
        {
            garden = await SceneCatalogue.ValidateGardenAsync(db, request.Garden, cancellationToken);
            if (!garden.IsValid)
            {
                fieldErrors["garden"] = [.. garden.Errors];
            }
        }

        var created = new List<CheckedRoom>(request.Created.Count);
        for (var i = 0; i < request.Created.Count; i++)
        {
            var geometry = await CheckGeometryAsync(request.Created[i].Geometry, $"created[{i}].geometry", fieldErrors, cancellationToken);
            var scene = await SceneCatalogue.ValidateAsync(db, request.Created[i].Scene, cancellationToken);
            if (!scene.IsValid)
            {
                fieldErrors[$"created[{i}].scene"] = [.. scene.Errors];
            }

            created.Add(new CheckedRoom(geometry!, scene));
        }

        var changed = new List<RoomGeometryResult?>(request.Rooms.Count);
        for (var i = 0; i < request.Rooms.Count; i++)
        {
            changed.Add(await CheckGeometryAsync(request.Rooms[i].Geometry, $"rooms[{i}].geometry", fieldErrors, cancellationToken));
        }

        var scenes = new List<SceneDocumentResult>(request.Scenes.Count);
        for (var i = 0; i < request.Scenes.Count; i++)
        {
            var scene = await SceneCatalogue.ValidateAsync(db, request.Scenes[i].Scene, cancellationToken);
            if (!scene.IsValid)
            {
                fieldErrors[$"scenes[{i}]"] = [.. scene.Errors];
            }

            scenes.Add(scene);
        }

        var deletedIds = request.Deleted.Select(d => d.Id).ToHashSet();
        if (request.Scenes.Any(s => deletedIds.Contains(s.RoomId)))
        {
            fieldErrors["scenes"] = ["A room being deleted can't have its scene saved."];
        }

        if (fieldErrors.Count > 0)
        {
            return AppError.Validation(fieldErrors, "Part of the house is not valid.");
        }

        // ---- Under the lock ----
        var strategy = db.Database.CreateExecutionStrategy();
        var outcome = await strategy.ExecuteAsync(async ct =>
        {
            // A retry starts again from what is in the database.
            db.ChangeTracker.Clear();
            await using var transaction = await db.Database.BeginTransactionAsync(ct);
            await AppLocks.AcquireAsync(db, AppLocks.Rooms(projectId), ct);
            var result = await ApplyAsync(project, request, layout, finishes, garden, created, changed, scenes, ct);
            if (result.Error is null)
            {
                await transaction.CommitAsync(ct);
            }

            return result;
        }, cancellationToken);
        db.ChangeTracker.Clear();
        if (outcome.Error is not null)
        {
            return outcome.Error;
        }

        LogHouseSaved(logger, project.OwnerId, projectId, request.Created.Count, request.Rooms.Count, request.Deleted.Count, request.Scenes.Count);
        return outcome.Response!;
    }

    private async Task<RoomGeometryResult?> CheckGeometryAsync(RoomGeometry geometry, string field, Dictionary<string, string[]> errors, CancellationToken cancellationToken)
    {
        var reconstructed = await reconstruction.ReconstructAsync(new ManualReconstructionInput(geometry), cancellationToken);
        if (reconstructed.IsSuccess)
        {
            return reconstructed.Value;
        }

        errors[field] = reconstructed.Error!.FieldErrors?.Values.SelectMany(v => v).ToArray() ?? [reconstructed.Error.Message];
        return null;
    }

    private async Task<SaveOutcome> ApplyAsync(
        Project project,
        SaveHouseRequest request,
        HouseLayoutResult? layout,
        HouseFinishesResult? finishes,
        HouseGardenResult? garden,
        IReadOnlyList<CheckedRoom> created,
        List<RoomGeometryResult?> changed,
        List<SceneDocumentResult> scenes,
        CancellationToken ct)
    {
        var projectId = project.Id;
        var version = await db.HouseVersions.FirstOrDefaultAsync(v => v.Id == request.VersionId && v.ProjectId == projectId, ct);
        if (version is null)
        {
            return new SaveOutcome(VersionNotFound, null, 0);
        }

        var rooms = await db.Rooms.Where(r => r.ProjectId == projectId).ToDictionaryAsync(r => r.Id, ct);
        if (request.Rooms.Any(c => !rooms.ContainsKey(c.Id)) || request.Deleted.Any(d => !rooms.ContainsKey(d.Id))
            || request.Scenes.Any(s => !rooms.ContainsKey(s.RoomId))
            || (request.Merges ?? []).Any(m => !rooms.ContainsKey(m.From) || !rooms.ContainsKey(m.Into)))
        {
            return new SaveOutcome(RoomNotFound, null, 0);
        }

        var designIds = request.Scenes.Select(s => s.DesignId).ToList();
        var designs = await db.Designs.Where(d => designIds.Contains(d.Id)).ToDictionaryAsync(d => d.Id, ct);
        if (request.Scenes.Any(s => !designs.TryGetValue(s.DesignId, out var d) || d.RoomId != s.RoomId || d.HouseVersionId != version.Id))
        {
            return new SaveOutcome(DesignNotFound, null, 0);
        }

        // ---- Versions: all checked before anything changes ----
        var stale = new List<string>();
        var layoutRow = await db.HouseLayouts.FirstOrDefaultAsync(l => l.ProjectId == projectId, ct);
        if (layout is not null)
        {
            var current = layoutRow is null ? null : Convert.ToBase64String(layoutRow.RowVersion);
            if (!string.Equals(current, request.LayoutVersion, StringComparison.Ordinal))
            {
                stale.Add("layout");
            }
        }

        // The outside finishes and the garden are both the version's, so both are checked against its row version.
        if ((finishes is not null || garden is not null) && !Matches(version, version.RowVersion, request.FinishesVersion))
        {
            stale.Add($"finishes:{version.Id}");
        }

        foreach (var change in request.Rooms)
        {
            if (!Matches(rooms[change.Id], rooms[change.Id].RowVersion, change.Version))
            {
                stale.Add($"room:{change.Id}");
            }
        }

        foreach (var deleted in request.Deleted)
        {
            if (!Matches(rooms[deleted.Id], rooms[deleted.Id].RowVersion, deleted.Version))
            {
                stale.Add($"room:{deleted.Id}");
            }
        }

        foreach (var change in request.Scenes)
        {
            if (!Matches(designs[change.DesignId], designs[change.DesignId].RowVersion, change.Version))
            {
                stale.Add($"design:{change.DesignId}");
            }
        }

        if (stale.Count > 0)
        {
            return new SaveOutcome(Stale(stale), null, 0);
        }

        var remaining = rooms.Count - request.Deleted.Count + request.Created.Count;
        if (remaining > ProjectRules.MaxRoomsPerProject)
        {
            return new SaveOutcome(AppError.Conflict("room_limit_reached", $"A project can have at most {ProjectRules.MaxRoomsPerProject} rooms."), null, 0);
        }

        // ---- The changes ----
        var now = time.GetUtcNow();
        if (request.Merges is { Count: > 0 } merges && await MergeRoomsAsync(version, merges, rooms, now, ct) is { } refused)
        {
            return new SaveOutcome(refused, null, 0);
        }

        if (layout is not null)
        {
            if (layoutRow is null)
            {
                layoutRow = HouseLayout.Create(project, layout, now);
                db.HouseLayouts.Add(layoutRow);
            }
            else
            {
                layoutRow.Replace(layout, now);
            }
        }

        if (finishes is not null)
        {
            version.ReplaceFinishes(finishes, now);
        }

        if (garden is not null)
        {
            version.ReplaceGarden(garden, now);
        }

        var removedWalls = new Dictionary<Guid, IReadOnlyList<string>>();
        for (var i = 0; i < request.Rooms.Count; i++)
        {
            var change = request.Rooms[i];
            var room = rooms[change.Id];
            room.Rename(change.Name, change.FloorLevel, now);
            room.PlaceInHouse(change.FloorLevel, change.PlanXMm, change.PlanYMm, change.PlanRotationDeg, now);
            if (!string.Equals(room.GeometryJson, changed[i]!.CanonicalJson, StringComparison.Ordinal))
            {
                removedWalls[room.Id] = room.ReplaceGeometry(changed[i]!, now);
            }
        }

        foreach (var deleted in request.Deleted)
        {
            var room = rooms[deleted.Id];
            await RoomFiles.QueueDeletionAsync(db, room, now, ct);
            db.Rooms.Remove(room);
        }

        for (var i = 0; i < request.Scenes.Count; i++)
        {
            designs[request.Scenes[i].DesignId].ReplaceScene(scenes[i], now);
        }

        var versions = await db.HouseVersions.Where(v => v.ProjectId == projectId).ToListAsync(ct);
        var currentVersion = versions.Single(v => v.IsCurrentState);
        var nextOrder = rooms.Count == 0 ? 0 : rooms.Values.Max(r => r.SortOrder) + 1;
        var newRooms = new List<(string Key, Room Room)>();
        var openDesigns = new Dictionary<Guid, Design>();
        for (var i = 0; i < request.Created.Count; i++)
        {
            var spec = request.Created[i];
            var room = Room.Create(project, spec.Name, spec.FloorLevel, nextOrder + i, created[i].Geometry, templateId: null, now);
            room.PlaceInHouse(spec.FloorLevel, spec.PlanXMm, spec.PlanYMm, spec.PlanRotationDeg, now);
            db.Rooms.Add(room);
            var first = Design.CreateCurrentState(room, now, created[i].Scene);
            first.AttachTo(currentVersion, now);
            db.Designs.Add(first);
            openDesigns[room.Id] = first;
            foreach (var other in versions.Where(v => !v.IsCurrentState))
            {
                var copy = first.CopyFor(other, now);
                db.Designs.Add(copy);
                if (other.Id == version.Id)
                {
                    openDesigns[room.Id] = copy;
                }
            }

            newRooms.Add((spec.Key, room));
        }

        // ---- Rules across the whole house: every room on one of its floors, every ceiling under its floor above ----
        var layoutDoc = layout?.Layout ?? layoutRow?.Layout();
        if (layoutDoc is not null)
        {
            var problem = FloorProblem(layoutDoc, rooms.Values.Where(r => !request.Deleted.Any(d => d.Id == r.Id)).Concat(newRooms.Select(n => n.Room)));
            if (problem is not null)
            {
                return new SaveOutcome(AppError.Validation("layout", problem), null, 0);
            }
        }

        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateConcurrencyException)
        {
            return new SaveOutcome(Stale(["unknown"]), null, 0);
        }

        foreach (var (roomId, walls) in removedWalls)
        {
            await RoomWalls.ClearRemovedAsync(db, roomId, walls, now, ct);
        }

        await db.Projects.Where(p => p.Id == projectId).ExecuteUpdateAsync(s => s.SetProperty(p => p.UpdatedAt, now), ct);

        // The open version's design of every room the save touched, with the new versions.
        var touched = request.Rooms.Select(r => r.Id).Concat(request.Scenes.Select(s => s.RoomId)).Concat(newRooms.Select(n => n.Room.Id)).Distinct().ToList();
        var missing = touched.Where(id => !openDesigns.ContainsKey(id)).ToList();
        if (missing.Count > 0)
        {
            foreach (var d in await db.Designs.Where(d => d.HouseVersionId == version.Id && missing.Contains(d.RoomId)).ToListAsync(ct))
            {
                openDesigns[d.RoomId] = d;
            }
        }

        var allRooms = rooms.Values.Concat(newRooms.Select(n => n.Room)).ToDictionary(r => r.Id);
        var saved = touched.Where(openDesigns.ContainsKey).Select(id => new SavedHouseRoom(
            id,
            Convert.ToBase64String(allRooms[id].RowVersion),
            openDesigns[id].Id,
            Convert.ToBase64String(openDesigns[id].RowVersion))).ToList();
        var response = new SaveHouseResponse(
            layoutRow is null ? null : Convert.ToBase64String(layoutRow.RowVersion),
            Convert.ToBase64String(version.RowVersion),
            saved,
            newRooms.ToDictionary(n => n.Key, n => n.Room.Id, StringComparer.Ordinal));
        return new SaveOutcome(null, response, removedWalls.Values.Sum(w => w.Count));
    }

    /// <summary>
    /// Rooms that went into others (ADR-165): their photos and wall photos move to the room that stays, and every version
    /// but the open one gets their furniture there. The open version's scenes come with the save. Runs before the rooms
    /// change, so a wall the room that stays had already keeps its own paint and photo.
    /// </summary>
    private async Task<AppError?> MergeRoomsAsync(HouseVersion open, IReadOnlyList<HouseRoomMerge> merges, Dictionary<Guid, Room> rooms, DateTimeOffset now, CancellationToken ct)
    {
        var ids = merges.SelectMany(m => new[] { m.From, m.Into }).Distinct().ToList();
        var designs = await db.Designs.Where(d => ids.Contains(d.RoomId) && d.HouseVersionId != null && d.HouseVersionId != open.Id).ToListAsync(ct);
        var photos = await db.Photos.Where(p => ids.Contains(p.RoomId)).ToListAsync(ct);
        var textures = await db.WallTextures.Where(t => ids.Contains(t.RoomId)).ToListAsync(ct);
        foreach (var merge in merges)
        {
            var into = rooms[merge.Into];
            var geometry = into.Geometry();
            var ownWalls = geometry.Walls.Select(w => w.Id).Concat((geometry.InteriorWalls ?? []).Select(w => w.Id)).ToHashSet(StringComparer.Ordinal);
            var transform = new RoomMergeTransform(merge.Dx, merge.Dy, merge.RotationDeg, merge.Walls);
            foreach (var target in designs.Where(d => d.RoomId == merge.Into))
            {
                var source = designs.SingleOrDefault(d => d.RoomId == merge.From && d.HouseVersionId == target.HouseVersionId);
                if (source is null)
                {
                    continue;
                }

                var scene = await SceneCatalogue.ValidateAsync(db, SceneMerge.Join(target.Scene(), source.Scene(), transform, ownWalls), ct);
                if (!scene.IsValid)
                {
                    return AppError.Conflict(
                        "rooms_do_not_merge",
                        $"{rooms[merge.From].Name} can't become part of {into.Name}: their furniture in the version {target.Name} doesn't fit in one room. Undo to keep them apart.");
                }

                target.ReplaceScene(scene, now);
            }

            foreach (var photo in photos.Where(p => p.RoomId == merge.From))
            {
                photo.MoveTo(into, photo.WallTag is { } tag ? merge.Walls.GetValueOrDefault(tag) : null);
            }

            foreach (var texture in textures.Where(t => t.RoomId == merge.From).ToList())
            {
                if (merge.Walls.TryGetValue(texture.WallId, out var wall) && !textures.Any(t => t.RoomId == merge.Into && t.WallId == wall))
                {
                    texture.MoveTo(into, wall);
                }
                else
                {
                    db.StorageDeletions.Add(StorageDeletion.ForKey(texture.StorageKey, "WallRemoved", now));
                    db.WallTextures.Remove(texture);
                    textures.Remove(texture);
                }
            }
        }

        try
        {
            await db.SaveChangesAsync(ct);
            return null;
        }
        catch (DbUpdateConcurrencyException)
        {
            return Stale(["unknown"]);
        }
    }

    /// <summary>The ceiling rule of PLAN section 20.2, with the planner engine's message.</summary>
    private static string? FloorProblem(HouseLayoutDocument layout, IEnumerable<Room> rooms)
    {
        var floors = layout.Floors.ToDictionary(f => f.Level);
        foreach (var room in rooms)
        {
            if (!floors.TryGetValue(room.FloorLevel, out var floor))
            {
                return $"{room.Name} is on a floor the house doesn't have.";
            }

            var ceiling = room.Geometry().CeilingHeightMm;
            var max = floor.HeightMm - HouseRules.SlabMm;
            if (ceiling > max)
            {
                return $"{room.Name}'s ceiling ({ceiling} mm) is too tall for {floor.Name}: at most {max} mm with the floor above.";
            }
        }

        return null;
    }

    /// <summary>True when <paramref name="sent"/> is the entity's current version; then the UPDATE checks it too.</summary>
    private bool Matches(object entity, byte[] current, string? sent)
    {
        if (sent is null || !Versions.TryParse(sent, out var expected) || !expected.AsSpan().SequenceEqual(current))
        {
            return false;
        }

        db.Entry(entity).Property("RowVersion").OriginalValue = expected;
        return true;
    }

    // ---- Versions ----

    /// <summary>A blank version (every room empty) or a copy of another, with every room's part, in one transaction.</summary>
    public async Task<Result<HouseVersionSummary>> CreateVersionAsync(Guid projectId, CreateHouseVersionRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var project = await db.Projects.AsNoTracking().FirstOrDefaultAsync(p => p.Id == projectId, cancellationToken);
        if (project is null)
        {
            return ProjectNotFound;
        }

        if (project.Type != ProjectType.House)
        {
            return NotAHouse;
        }

        await EnsureVersionsAsync(project, cancellationToken);
        var strategy = db.Database.CreateExecutionStrategy();
        var outcome = await strategy.ExecuteAsync(async ct =>
        {
            db.ChangeTracker.Clear();
            await using var transaction = await db.Database.BeginTransactionAsync(ct);
            await AppLocks.AcquireAsync(db, AppLocks.Rooms(projectId), ct);
            if (await db.HouseVersions.CountAsync(v => v.ProjectId == projectId, ct) >= HouseRules.MaxVersions)
            {
                return (Error: VersionLimit, Id: Guid.Empty);
            }

            var now = time.GetUtcNow();
            var rooms = await db.Rooms.Where(r => r.ProjectId == projectId).ToListAsync(ct);
            HouseVersion version;
            if (request.DuplicateFromId is { } sourceId)
            {
                var source = await db.HouseVersions.FirstOrDefaultAsync(v => v.Id == sourceId && v.ProjectId == projectId, ct);
                if (source is null)
                {
                    return (Error: VersionNotFound, Id: Guid.Empty);
                }

                version = source.Duplicate(request.Name, now);
                var sourceDesigns = await db.Designs.Where(d => d.HouseVersionId == sourceId).ToDictionaryAsync(d => d.RoomId, ct);
                foreach (var room in rooms)
                {
                    db.Designs.Add(sourceDesigns.TryGetValue(room.Id, out var d) ? d.CopyFor(version, now) : Design.BlankFor(room, version, now));
                }
            }
            else
            {
                version = HouseVersion.CreateProposal(project, request.Name, now);
                foreach (var room in rooms)
                {
                    db.Designs.Add(Design.BlankFor(room, version, now));
                }
            }

            db.HouseVersions.Add(version);
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            return (Error: (AppError?)null, Id: version.Id);
        }, cancellationToken);
        db.ChangeTracker.Clear();
        if (outcome.Error is not null)
        {
            return outcome.Error;
        }

        LogVersionCreated(logger, project.OwnerId, outcome.Id, request.DuplicateFromId is not null);
        return (await VersionSummariesAsync(projectId, cancellationToken)).Single(v => v.Id == outcome.Id);
    }

    /// <summary>Renames the version and every room's part of it. A sent If-Match must be current (412 otherwise).</summary>
    public async Task<Result<HouseVersionSummary>> RenameVersionAsync(Guid id, UpdateHouseVersionRequest request, string? ifMatch, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var version = await db.HouseVersions.FirstOrDefaultAsync(v => v.Id == id, cancellationToken);
        if (version is null)
        {
            return VersionNotFound;
        }

        if (ifMatch is not null && !Matches(version, version.RowVersion, ifMatch))
        {
            return Stale([$"version:{id}"]);
        }

        var now = time.GetUtcNow();
        version.Rename(request.Name, now);
        var strategy = db.Database.CreateExecutionStrategy();
        var saved = await strategy.ExecuteAsync(async ct =>
        {
            await using var transaction = await db.Database.BeginTransactionAsync(ct);
            try
            {
                await db.SaveChangesAsync(ct);
            }
            catch (DbUpdateConcurrencyException)
            {
                return false;
            }

            await db.Designs.Where(d => d.HouseVersionId == id)
                .ExecuteUpdateAsync(s => s.SetProperty(d => d.Name, version.Name).SetProperty(d => d.UpdatedAt, now), ct);
            await transaction.CommitAsync(ct);
            return true;
        }, cancellationToken);
        if (!saved)
        {
            return Stale([$"version:{id}"]);
        }

        return (await VersionSummariesAsync(version.ProjectId, cancellationToken)).Single(v => v.Id == id);
    }

    /// <summary>Deletes a proposal and every room's part of it; their files go through the deletion outbox. The current state stays.</summary>
    public async Task<Result> DeleteVersionAsync(Guid id, CancellationToken cancellationToken)
    {
        var version = await db.HouseVersions.AsNoTracking().FirstOrDefaultAsync(v => v.Id == id, cancellationToken);
        if (version is null)
        {
            return VersionNotFound;
        }

        if (version.IsCurrentState)
        {
            return AppError.Conflict("current_state_version", "The current state of a house can't be deleted. Delete the project instead.");
        }

        var strategy = db.Database.CreateExecutionStrategy();
        var deleted = await strategy.ExecuteAsync(async ct =>
        {
            db.ChangeTracker.Clear();
            await using var transaction = await db.Database.BeginTransactionAsync(ct);
            await AppLocks.AcquireAsync(db, AppLocks.Rooms(version.ProjectId), ct);
            var tracked = await db.HouseVersions.FirstOrDefaultAsync(v => v.Id == id, ct);
            if (tracked is null)
            {
                return false;
            }

            var now = time.GetUtcNow();
            var designs = await db.Designs.Where(d => d.HouseVersionId == id).ToListAsync(ct);
            foreach (var design in designs)
            {
                db.StorageDeletions.Add(StorageDeletion.ForPrefix(StorageKeys.DesignPrefix(design.OwnerId, version.ProjectId, design.RoomId, design.Id), "DesignDeleted", now));
                db.Designs.Remove(design);
            }

            db.StorageDeletions.Add(StorageDeletion.ForPrefix(StorageKeys.HouseVersionPrefix(version.OwnerId, version.ProjectId, id), "HouseVersionDeleted", now));
            db.HouseVersions.Remove(tracked);
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            return true;
        }, cancellationToken);
        db.ChangeTracker.Clear();
        if (!deleted)
        {
            return VersionNotFound;
        }

        LogVersionDeleted(logger, version.OwnerId, id);
        return Result.Success();
    }

    /// <summary>
    /// Stores a render of the version as its thumbnail, as for a design (ADR-095): the image pipeline, the malware
    /// scan hook, a content-hashed key, and the replaced file through the deletion outbox.
    /// </summary>
    public async Task<Result<HouseVersionSummary>> SetThumbnailAsync(Guid id, Stream content, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(content);
        var version = await db.HouseVersions.AsNoTracking().FirstOrDefaultAsync(v => v.Id == id, cancellationToken);
        if (version is null)
        {
            return VersionNotFound;
        }

        var processed = await images.ProcessAsync(content, ImageProfile.Thumbnail, cancellationToken);
        if (!processed.IsSuccess)
        {
            LogThumbnailRejected(logger, version.OwnerId, id, processed.Error!.Code);
            return processed.Error;
        }

        var image = processed.Value;
        await using (var scanStream = new MemoryStream(image.Main, writable: false))
        {
            if (await scanner.ScanAsync(scanStream, cancellationToken) != MalwareScanVerdict.Clean)
            {
                LogThumbnailRejected(logger, version.OwnerId, id, UploadErrors.Infected);
                return new AppError(ErrorKind.Validation, UploadErrors.Infected, "The file was rejected by the malware scanner.")
                {
                    FieldErrors = new Dictionary<string, string[]> { ["file"] = ["The file was rejected by the malware scanner."] },
                };
            }
        }

        var key = StorageKeys.HouseVersionThumbnail(version.OwnerId, version.ProjectId, id, image.MainSha256);
        var now = time.GetUtcNow();
        await using (var stream = new MemoryStream(image.Main, writable: false))
        {
            await storage.PutAsync(key, stream, StorageContentTypes.FromKey(key), cancellationToken);
        }

        var strategy = db.Database.CreateExecutionStrategy();
        var stored = await strategy.ExecuteAsync(async ct =>
        {
            db.ChangeTracker.Clear();
            await using var transaction = await db.Database.BeginTransactionAsync(ct);
            await AppLocks.AcquireAsync(db, AppLocks.HouseVersionThumbnail(id), ct);
            var tracked = await db.HouseVersions.FirstOrDefaultAsync(v => v.Id == id, ct);
            if (tracked is null)
            {
                return false;
            }

            var thumbnail = await db.HouseVersionThumbnails.FirstOrDefaultAsync(t => t.HouseVersionId == id, ct);
            if (thumbnail is null)
            {
                db.HouseVersionThumbnails.Add(HouseVersionThumbnail.Create(tracked, key, image.Width, image.Height, now));
            }
            else
            {
                // An identical render has the same key: keep the file, just note when it was rendered.
                if (thumbnail.StorageKey != key)
                {
                    db.StorageDeletions.Add(StorageDeletion.ForKey(thumbnail.StorageKey, "HouseVersionThumbnailReplaced", now));
                }

                thumbnail.Replace(key, image.Width, image.Height, now);
            }

            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            return true;
        }, cancellationToken);
        db.ChangeTracker.Clear();
        if (!stored)
        {
            // Nothing points to the file; the orphan sweeper would remove it, but there is no reason to wait.
            await storage.DeleteAsync(key, cancellationToken);
            return VersionNotFound;
        }

        LogThumbnailStored(logger, version.OwnerId, id, image.Main.Length);
        return (await VersionSummariesAsync(version.ProjectId, cancellationToken)).Single(v => v.Id == id);
    }

    [LoggerMessage(EventId = 4050, EventName = "HouseUpgraded", Level = LogLevel.Information,
        Message = "User {UserId}'s house {ProjectId} was moved to house versions ({Created} versions or designs added).")]
    private static partial void LogHouseUpgraded(ILogger logger, Guid userId, Guid projectId, int created);

    [LoggerMessage(EventId = 4051, EventName = "HouseSaved", Level = LogLevel.Information,
        Message = "User {UserId} saved house {ProjectId} ({Created} rooms created, {Changed} changed, {Deleted} deleted, {Scenes} scenes).")]
    private static partial void LogHouseSaved(ILogger logger, Guid userId, Guid projectId, int created, int changed, int deleted, int scenes);

    [LoggerMessage(EventId = 4052, EventName = "HouseVersionCreated", Level = LogLevel.Information,
        Message = "User {UserId} created house version {VersionId} (duplicate: {Duplicate}).")]
    private static partial void LogVersionCreated(ILogger logger, Guid userId, Guid versionId, bool duplicate);

    [LoggerMessage(EventId = 4053, EventName = "HouseVersionDeleted", Level = LogLevel.Information, Message = "User {UserId} deleted house version {VersionId}.")]
    private static partial void LogVersionDeleted(ILogger logger, Guid userId, Guid versionId);

    [LoggerMessage(EventId = 4054, EventName = "HouseVersionThumbnailStored", Level = LogLevel.Information,
        Message = "User {UserId} stored a thumbnail for house version {VersionId} ({Bytes} bytes).")]
    private static partial void LogThumbnailStored(ILogger logger, Guid userId, Guid versionId, int bytes);

    [LoggerMessage(EventId = 3006, EventName = "HouseVersionThumbnailRejected", Level = LogLevel.Warning,
        Message = "Thumbnail upload by {UserId} for house version {VersionId} rejected: {Reason}.")]
    private static partial void LogThumbnailRejected(ILogger logger, Guid userId, Guid versionId, string reason);
}

/// <summary>
/// Moving a house's room designs over to house versions (PLAN section 20.4), and giving a new room its part of every
/// version. Callers hold the project's rooms lock in an open transaction.
/// </summary>
internal static class HouseUpgrade
{
    /// <summary>Returns how many versions and designs it added (0 when the house was already moved over).</summary>
    public static async Task<int> RunAsync(AppDbContext db, Project project, DateTimeOffset now, CancellationToken ct)
    {
        var projectId = project.Id;
        var versions = await db.HouseVersions.Where(v => v.ProjectId == projectId).ToListAsync(ct);
        var rooms = await db.Rooms.Where(r => r.ProjectId == projectId).ToListAsync(ct);
        var roomIds = rooms.Select(r => r.Id).ToList();
        var designs = await db.Designs.Where(d => roomIds.Contains(d.RoomId)).OrderBy(d => d.CreatedAt).ThenBy(d => d.Id).ToListAsync(ct);
        var added = 0;
        var current = versions.FirstOrDefault(v => v.IsCurrentState);
        if (current is null)
        {
            current = HouseVersion.CreateCurrentState(project, now);
            db.HouseVersions.Add(current);
            versions.Add(current);
            added++;
        }

        // Which room already has a design in which version, and the proposals by name.
        var taken = designs.Where(d => d.HouseVersionId is not null).Select(d => (d.RoomId, d.HouseVersionId!.Value)).ToHashSet();
        var byName = versions.Where(v => !v.IsCurrentState).GroupBy(v => Key(v.Name))
            .ToDictionary(g => g.Key, g => g.OrderBy(v => v.CreatedAt).ThenBy(v => v.Id).ToList(), StringComparer.Ordinal);
        foreach (var design in designs.Where(d => d.HouseVersionId is null))
        {
            HouseVersion? target;
            if (design.IsCurrentState)
            {
                target = taken.Contains((design.RoomId, current.Id)) ? null : current;
            }
            else
            {
                // The first version with this name the room has no part in yet; a second proposal of the same name in
                // one room starts a version of its own, "Name (2)".
                var key = Key(design.Name);
                if (!byName.TryGetValue(key, out var named))
                {
                    named = [];
                    byName[key] = named;
                }

                target = named.FirstOrDefault(v => !taken.Contains((design.RoomId, v.Id)));
                if (target is null)
                {
                    var name = design.Name.Trim();
                    target = HouseVersion.CreateProposal(project, named.Count == 0 ? name : Fit(name, $" ({named.Count + 1})"), design.CreatedAt);
                    db.HouseVersions.Add(target);
                    versions.Add(target);
                    named.Add(target);
                    added++;
                }
            }

            if (target is null)
            {
                continue;
            }

            design.AttachTo(target, now);
            taken.Add((design.RoomId, target.Id));
        }

        // A room with no part in a version gets a copy of its current state, so it looks as it does now.
        foreach (var version in versions.Where(v => !v.IsCurrentState))
        {
            foreach (var room in rooms.Where(r => !taken.Contains((r.Id, version.Id))))
            {
                var currentDesign = designs.FirstOrDefault(d => d.RoomId == room.Id && d.IsCurrentState);
                db.Designs.Add(currentDesign is null ? Design.BlankFor(room, version, now) : currentDesign.CopyFor(version, now));
                taken.Add((room.Id, version.Id));
                added++;
            }
        }

        await db.SaveChangesAsync(ct);
        return added;
    }

    /// <summary>
    /// Gives a room just added to a house its part of every version: <paramref name="first"/> (its current state) joins
    /// the house's current state and each proposal gets a copy. A house not yet moved over is left for its first opening.
    /// </summary>
    public static async Task ForNewRoomAsync(AppDbContext db, Guid projectId, Design first, DateTimeOffset now, CancellationToken ct)
    {
        var versions = await db.HouseVersions.Where(v => v.ProjectId == projectId).ToListAsync(ct);
        var current = versions.FirstOrDefault(v => v.IsCurrentState);
        if (current is null)
        {
            return;
        }

        first.AttachTo(current, now);
        foreach (var version in versions.Where(v => !v.IsCurrentState))
        {
            db.Designs.Add(first.CopyFor(version, now));
        }
    }

    /// <summary>
    /// A house becoming a Room project again (one room at most): its versions' designs become the room's own designs,
    /// and the versions and layout go.
    /// </summary>
    public static async Task DetachAsync(AppDbContext db, Guid projectId, DateTimeOffset now, CancellationToken ct)
    {
        var versions = await db.HouseVersions.Where(v => v.ProjectId == projectId).ToListAsync(ct);
        if (versions.Count == 0)
        {
            return;
        }

        var ids = versions.Select(v => v.Id).ToList();
        foreach (var design in await db.Designs.Where(d => d.HouseVersionId != null && ids.Contains(d.HouseVersionId.Value)).ToListAsync(ct))
        {
            design.Detach(now);
        }

        await db.SaveChangesAsync(ct);
        foreach (var version in versions)
        {
            db.StorageDeletions.Add(StorageDeletion.ForPrefix(StorageKeys.HouseVersionPrefix(version.OwnerId, projectId, version.Id), "HouseVersionDeleted", now));
            db.HouseVersions.Remove(version);
        }

        await db.HouseLayouts.Where(l => l.ProjectId == projectId).ExecuteDeleteAsync(ct);
        await db.SaveChangesAsync(ct);
    }

    /// <summary>Names compared ignoring case and spaces at the ends.</summary>
    private static string Key(string name) => name.Trim().ToUpperInvariant();

    private static string Fit(string name, string suffix) =>
        name.Length + suffix.Length <= DesignRules.NameMaxLength ? name + suffix : name[..(DesignRules.NameMaxLength - suffix.Length)] + suffix;
}
