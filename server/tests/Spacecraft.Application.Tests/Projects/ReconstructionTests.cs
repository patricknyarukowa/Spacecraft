using Spacecraft.Application.Common;
using Spacecraft.Application.Geometry;
using Spacecraft.Application.Projects;
using Spacecraft.Domain.Geometry;

namespace Spacecraft.Application.Tests.Projects;

public sealed class ReconstructionTests
{
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    [Fact]
    public async Task The_manual_provider_validates_normalises_and_stamps_the_source()
    {
        var provider = new ManualReconstructionProvider();
        var claimed = RoomShapes.Rectangle(4000, 3000) with { Source = new GeometrySource("arcore", 9) };

        var result = await provider.ReconstructAsync(new ManualReconstructionInput(claimed), _ct);

        result.IsSuccess.Should().BeTrue();
        result.Value.Geometry!.Source.Should().Be(new GeometrySource("manual", ManualReconstructionProvider.Version));
        result.Value.CanonicalJson.Should().Contain("\"provider\":\"manual\"");
    }

    [Fact]
    public async Task The_manual_provider_reports_every_validation_message_under_geometry()
    {
        var bad = RoomShapes.Rectangle(4000, 3000) with { Openings = [RoomShapes.Window("o1", "w1", 3500), RoomShapes.Door("o2", "w9", 0)] };

        var result = await new ManualReconstructionProvider().ReconstructAsync(new ManualReconstructionInput(bad), _ct);

        result.IsSuccess.Should().BeFalse();
        result.Error!.Kind.Should().Be(ErrorKind.Validation);
        result.Error.FieldErrors!["geometry"].Should().Equal("Opening o1 does not fit within wall w1.", "Opening o2 is on a wall that does not exist.");
    }

    [Fact]
    public async Task The_dispatcher_picks_the_provider_for_the_input()
    {
        var reconstruction = new RoomReconstruction([new ManualReconstructionProvider()]);

        (await reconstruction.ReconstructAsync(new ManualReconstructionInput(RoomShapes.Rectangle(3000, 3000)), _ct)).IsSuccess.Should().BeTrue();
        await FluentActions.Invoking(() => reconstruction.ReconstructAsync(new DepthInput(), _ct)).Should().ThrowAsync<InvalidOperationException>();
        (await new ManualReconstructionProvider().ReconstructAsync(new DepthInput(), _ct)).IsSuccess.Should().BeFalse();
    }

    [Theory]
    [InlineData(0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0, 1.0, null)]
    [InlineData(0.0, 0.0, 1.0, 0.0, 1.0, 1.01, 0.0, 1.0, "inside the photo")]
    [InlineData(0.0, 0.0, 1.0, 1.0, 1.0, 0.0, 0.0, 1.0, "in order")]
    public void Wall_texture_requests_are_validated(double x1, double y1, double x2, double y2, double x3, double y3, double x4, double y4, string? error)
    {
        var request = new CreateWallTextureRequest("w1", [new(x1, y1), new(x2, y2), new(x3, y3), new(x4, y4)]);

        var result = new CreateWallTextureRequestValidator().Validate(request);

        if (error is null)
        {
            result.IsValid.Should().BeTrue();
        }
        else
        {
            result.Errors.Should().ContainSingle().Which.ErrorMessage.Should().Contain(error);
        }

        new CreateWallTextureRequestValidator().Validate(request with { WallId = "W1" }).IsValid.Should().BeFalse();
        new CreateWallTextureRequestValidator().Validate(request with { Corners = null! }).IsValid.Should().BeFalse();
    }

    private sealed record DepthInput : ReconstructionInput;
}
