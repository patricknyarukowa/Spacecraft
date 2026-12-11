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
// an upload is, then checked and searched with the real model, and the furniture is placed in a length x width room.
// Nothing leaves this machine. Usage (scripts/test-vision.ps1 wraps it):
//   Spacecraft.VisionCheck <models folder> <catalogue manifest> <length mm> <width mm> <photo>=<wall> [<photo>=<wall> ...]
if (args.Length < 5)
{
    Console.Error.WriteLine("Usage: Spacecraft.VisionCheck <models folder> <catalogue manifest.json> <length mm> <width mm> <photo>=<w1..w4> ...");
    return 2;
}

var modelsFolder = Path.GetFullPath(args[0]);
var length = int.Parse(args[2], CultureInfo.InvariantCulture);
var width = int.Parse(args[3], CultureInfo.InvariantCulture);
var geometry = RoomGeometryJson.Validate(RoomShapes.Rectangle(length, width)).Geometry
    ?? throw new ArgumentException("The room size is not valid.");

using var images = new MagickImageProcessor(NullLogger<MagickImageProcessor>.Instance);
var settings = Options.Create(new ReconstructionSettings { Enabled = true, ModelsPath = modelsFolder });
using var vision = new OnnxRoomVision(settings, images, new ToolEnvironment(), NullLogger<OnnxRoomVision>.Instance);
var problem = vision.Initialise();
if (problem is not null)
{
    Console.Error.WriteLine($"The model can't be used: {problem}. Run scripts/export-models.ps1 first.");
    return 1;
}

var checks = new List<(PhotoAssignment, PhotoQuality?)>();
var analysed = new List<AnalysedPhoto>();
foreach (var argument in args.Skip(4))
{
    var split = argument.LastIndexOf('=');
    var (path, wall) = (argument[..split], argument[(split + 1)..]);
    var assignment = new PhotoAssignment(Guid.NewGuid(), wall);
    await using var file = File.OpenRead(path);
    var stored = await images.ProcessAsync(file, ImageProfile.Photo, CancellationToken.None);
    if (!stored.IsSuccess)
    {
        Console.WriteLine($"{Path.GetFileName(path)}: refused by the upload pipeline ({stored.Error!.Message})");
        checks.Add((assignment, null));
        continue;
    }

    var quality = await vision.MeasureAsync(new MemoryStream(stored.Value.Main), CancellationToken.None);
    var detections = await vision.DetectAsync(new MemoryStream(stored.Value.Main), CancellationToken.None);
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
Console.WriteLine($"\nProposal for a {length} x {width} mm room:");
foreach (var item in proposal.Items)
{
    Console.WriteLine(string.Create(CultureInfo.InvariantCulture,
        $"    {item.Id,-4} {item.Label,-16} -> {names[item.CatalogueItemId],-24} on {item.WallId} at ({item.Position.X}, {item.Position.Y}, height {item.Position.ElevationMm}) rotation {item.RotationDeg} score {item.Score:0.00}{(item.Suggested ? " ticked" : string.Empty)}{(item.AnotherRoom ? "  [another room?]" : string.Empty)}"));
}

foreach (var opening in proposal.Openings)
{
    Console.WriteLine($"    {opening.Id,-4} {opening.Type,-16} on {opening.WallId} at {opening.OffsetMm} mm, {opening.WidthMm} mm wide");
}

foreach (var missing in proposal.NotInCatalogue)
{
    Console.WriteLine($"    not in the catalogue: {missing.Label}");
}

return 0;

internal sealed class ToolEnvironment : IHostEnvironment
{
    public string EnvironmentName { get; set; } = Environments.Development;

    public string ApplicationName { get; set; } = "Spacecraft.VisionCheck";

    public string ContentRootPath { get; set; } = Directory.GetCurrentDirectory();

    public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
}
