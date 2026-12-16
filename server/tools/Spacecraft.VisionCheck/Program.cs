using System.Globalization;
using System.Text.Json;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Spacecraft.Application.Common;
using Spacecraft.Application.Reconstructions;
using Spacecraft.Domain.Catalogue;
using Spacecraft.Domain.Geometry;
using Spacecraft.Infrastructure.Imaging;
using Spacecraft.Infrastructure.Reconstructions;
using Spacecraft.Infrastructure.Reconstructions.Vision;

// Runs the server's rooms-from-photos analysis on local photos, exactly as a job would: each photo is re-encoded as
// an upload is, then checked and searched with the real model, and the furniture is placed in the room. Nothing
// leaves this machine. Usage (scripts/test-vision.ps1 wraps the first form):
//   Spacecraft.VisionCheck <models folder> <catalogue manifest> <length mm> <width mm> <photo>=<wall> [<photo>=<wall> ...]
//   Spacecraft.VisionCheck <models folder> <catalogue manifest> --case <case.json> [--detections <cache.json>]
// A case file is { "geometry": RoomGeometry, "photos": [{ "path": "...", "wall": "w1" }] }, for any floor plan. With
// --detections, the model's findings are saved there on the first run and read back afterwards, so placement rules
// can be tuned without running the model again (about 9 s a photo).
if (args.Length < 4)
{
    Console.Error.WriteLine("Usage: Spacecraft.VisionCheck <models folder> <catalogue manifest.json> (<length mm> <width mm> <photo>=<w1..w4> ... | --case <case.json> [--detections <cache.json>])");
    return 2;
}

var modelsFolder = Path.GetFullPath(args[0]);
RoomGeometry geometry;
List<(string Path, string Wall)> inputs;
string? cachePath = null;
if (args[2] == "--case")
{
    using var caseFile = JsonDocument.Parse(await File.ReadAllTextAsync(args[3]));
    geometry = RoomGeometryJson.Validate(caseFile.RootElement.GetProperty("geometry").Deserialize<RoomGeometry>(RoomGeometryJson.Options)).Geometry
        ?? throw new ArgumentException("The case's floor plan is not valid.");
    inputs = [.. caseFile.RootElement.GetProperty("photos").EnumerateArray().Select(p => (p.GetProperty("path").GetString()!, p.GetProperty("wall").GetString()!))];
    cachePath = args.Length >= 6 && args[4] == "--detections" ? Path.GetFullPath(args[5]) : null;
}
else
{
    var length = int.Parse(args[2], CultureInfo.InvariantCulture);
    var width = int.Parse(args[3], CultureInfo.InvariantCulture);
    geometry = RoomGeometryJson.Validate(RoomShapes.Rectangle(length, width)).Geometry
        ?? throw new ArgumentException("The room size is not valid.");
    inputs = [.. args.Skip(4).Select(a => (a[..a.LastIndexOf('=')], a[(a.LastIndexOf('=') + 1)..]))];
}

var cache = cachePath is not null && File.Exists(cachePath)
    ? JsonSerializer.Deserialize<Dictionary<string, CachedPhoto>>(await File.ReadAllTextAsync(cachePath))!
    : null;
using var images = new MagickImageProcessor(NullLogger<MagickImageProcessor>.Instance);
var settings = Options.Create(new ReconstructionSettings { Enabled = true, ModelsPath = modelsFolder });
using var vision = new OnnxRoomVision(settings, images, new ToolEnvironment(), NullLogger<OnnxRoomVision>.Instance);
if (cache is null && vision.Initialise() is { } problem)
{
    Console.Error.WriteLine($"The model can't be used: {problem}. Run scripts/export-models.ps1 first.");
    return 1;
}

var checks = new List<(PhotoAssignment, PhotoQuality?)>();
var analysed = new List<AnalysedPhoto>();
var saved = new Dictionary<string, CachedPhoto>(StringComparer.Ordinal);
foreach (var (path, wall) in inputs)
{
    var assignment = new PhotoAssignment(Guid.NewGuid(), wall);
    PhotoQuality quality;
    IReadOnlyList<Detection> detections;
    if (cache is not null && cache.TryGetValue(path, out var cached))
    {
        (quality, detections) = (cached.Quality, cached.Detections);
    }
    else
    {
        await using var file = File.OpenRead(path);
        var stored = await images.ProcessAsync(file, ImageProfile.Photo, CancellationToken.None);
        if (!stored.IsSuccess)
        {
            Console.WriteLine($"{Path.GetFileName(path)}: refused by the upload pipeline ({stored.Error!.Message})");
            checks.Add((assignment, null));
            continue;
        }

        quality = await vision.MeasureAsync(new MemoryStream(stored.Value.Main), CancellationToken.None);
        detections = await vision.DetectAsync(new MemoryStream(stored.Value.Main), CancellationToken.None);
    }

    saved[path] = new CachedPhoto(quality, [.. detections]);
    checks.Add((assignment, quality));
    analysed.Add(new AnalysedPhoto(assignment, quality.Width, quality.Height, detections));
    var (codes, _) = PhotoCheckRules.Evaluate(quality);
    Console.WriteLine(string.Create(CultureInfo.InvariantCulture,
        $"{Path.GetFileName(path)} -> {wall}: {quality.Width}x{quality.Height}, sharpness {quality.Sharpness}, lines {quality.Lines}, brightness {quality.MeanBrightness}, tilt {quality.TiltDeg}; advice: {(codes.Count == 0 ? "none" : string.Join(", ", codes))}"));
    foreach (var d in detections.OrderByDescending(d => d.Score))
    {
        Console.WriteLine(string.Create(CultureInfo.InvariantCulture, $"    {d.Label,-16} {d.Score:0.00}  x {d.Box.X:0.00} y {d.Box.Y:0.00} w {d.Box.W:0.00} h {d.Box.H:0.00}"));
    }
}

if (cachePath is not null && cache is null)
{
    await File.WriteAllTextAsync(cachePath, JsonSerializer.Serialize(saved));
}

var check = PhotoCheckRules.Check(geometry, checks);
Console.WriteLine($"\nPhoto check: {check.Verdict}");
foreach (var advice in check.Advice)
{
    Console.WriteLine($"    {advice.Code}{(advice.WallId is null ? string.Empty : " on " + advice.WallId)}{(advice.Blocking ? " (blocking)" : string.Empty)}");
}

using var manifest = JsonDocument.Parse(await File.ReadAllTextAsync(args[1]));
var catalogue = manifest.RootElement.GetProperty("items").EnumerateArray()
    .Select(i => new CatalogueCandidate(
        Guid.Parse(i.GetProperty("id").GetString()!),
        i.GetProperty("name").GetString()!,
        i.GetProperty("widthMm").GetInt32(),
        i.GetProperty("depthMm").GetInt32(),
        i.GetProperty("heightMm").GetInt32(),
        i.TryGetProperty("elevationMm", out var e) ? e.GetInt32() : 0))
    .ToList();
var names = catalogue.ToDictionary(c => c.Id, c => c.Name);

// As ReconstructionProcessor does: the "Box" stands in for anything without a model and is never matched itself.
var box = catalogue.Find(c => c.Id == CatalogueRules.BoxItemId);
catalogue.RemoveAll(c => c.Id == CatalogueRules.BoxItemId);
var proposal = FurniturePlacement.Propose(geometry, analysed, catalogue, box);
Console.WriteLine($"\nProposal for a room of {geometry.Corners.Count} corners:");
foreach (var item in proposal.Items)
{
    Console.WriteLine(string.Create(CultureInfo.InvariantCulture,
        $"    {item.Id,-4} {item.Label,-16} -> {names[item.CatalogueItemId],-24} on {item.WallId} at ({item.Position.X}, {item.Position.Y}, height {item.Position.ElevationMm}) rotation {item.RotationDeg} score {item.Score:0.00}{(item.Suggested ? " ticked" : string.Empty)}{(item.AnotherRoom ? "  [another room?]" : string.Empty)}"));
}

foreach (var opening in proposal.Openings)
{
    Console.WriteLine(string.Create(CultureInfo.InvariantCulture,
        $"    {opening.Id,-4} {opening.Type,-16} on {opening.WallId} at {opening.OffsetMm} mm, {opening.WidthMm} x {opening.HeightMm} mm, sill {opening.SillMm}, score {opening.Score:0.00}"));
}

foreach (var missing in proposal.NotInCatalogue)
{
    Console.WriteLine($"    not in the catalogue: {missing.Label}");
}

return 0;

internal sealed record CachedPhoto(PhotoQuality Quality, List<Detection> Detections);

internal sealed class ToolEnvironment : IHostEnvironment
{
    public string EnvironmentName { get; set; } = Environments.Development;

    public string ApplicationName { get; set; } = "Spacecraft.VisionCheck";

    public string ContentRootPath { get; set; } = Directory.GetCurrentDirectory();

    public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
}
