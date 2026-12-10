using Spacecraft.Application.Geometry;
using Spacecraft.Application.Reconstructions;
using Spacecraft.Domain.Geometry;

namespace Spacecraft.Application.Tests.Reconstructions;

public sealed class ReconstructionContractTests
{
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    private static StartReconstructionRequest Start(RoomShapeRequest shape, int? ceiling = null, params PhotoAssignmentRequest[] photos) =>
        new(shape, ceiling, photos.Length == 0 ? [new PhotoAssignmentRequest(Guid.NewGuid(), "w1")] : photos);

    [Fact]
    public void A_rectangle_needs_a_length_and_width_in_range()
    {
        var validator = new StartReconstructionRequestValidator();

        validator.Validate(Start(new RoomShapeRequest("rectangle", 5000, 5500), 3250)).IsValid.Should().BeTrue();
        validator.Validate(Start(new RoomShapeRequest("rectangle", 5000, null))).Errors.Should().ContainSingle(e => e.PropertyName == "Shape.WidthMm");
        validator.Validate(Start(new RoomShapeRequest("rectangle", 999, 30_001))).Errors.Should().HaveCount(2);
        validator.Validate(Start(new RoomShapeRequest("circle", null, null))).IsValid.Should().BeFalse();
        validator.Validate(Start(new RoomShapeRequest("current", 5000, null))).IsValid.Should().BeFalse();
        validator.Validate(Start(new RoomShapeRequest("current", null, null), 1700)).IsValid.Should().BeFalse();
    }

    [Fact]
    public void Photos_are_one_to_thirty_distinct_each_with_a_wall()
    {
        var validator = new StartReconstructionRequestValidator();
        var id = Guid.NewGuid();
        var shape = new RoomShapeRequest("current", null, null);

        validator.Validate(new StartReconstructionRequest(shape, null, [])).IsValid.Should().BeFalse();
        validator.Validate(new StartReconstructionRequest(shape, null, [.. Enumerable.Range(0, 31).Select(_ => new PhotoAssignmentRequest(Guid.NewGuid(), "w1"))]))
            .IsValid.Should().BeFalse();
        validator.Validate(Start(shape, null, new PhotoAssignmentRequest(id, "w1"), new PhotoAssignmentRequest(id, "w2"))).IsValid.Should().BeFalse();
        validator.Validate(Start(shape, null, new PhotoAssignmentRequest(id, "W1"))).IsValid.Should().BeFalse();
        validator.Validate(Start(shape, null, new PhotoAssignmentRequest(id, "../w1"))).IsValid.Should().BeFalse();
        validator.Validate(Start(shape, null, new PhotoAssignmentRequest(Guid.Empty, "w1"))).IsValid.Should().BeFalse();
    }

    [Fact]
    public void Accepting_needs_a_known_target_and_distinct_items()
    {
        var validator = new AcceptReconstructionRequestValidator();
        var item = new AcceptedItem("f1", Guid.NewGuid());

        validator.Validate(new AcceptReconstructionRequest([item], ["pd1"], AcceptTargets.NewDesign)).IsValid.Should().BeTrue();
        validator.Validate(new AcceptReconstructionRequest([], [], AcceptTargets.Current)).IsValid.Should().BeTrue();
        validator.Validate(new AcceptReconstructionRequest([item, item], [], AcceptTargets.Current)).IsValid.Should().BeFalse();
        validator.Validate(new AcceptReconstructionRequest([item], ["pd1", "pd1"], AcceptTargets.Current)).IsValid.Should().BeFalse();
        validator.Validate(new AcceptReconstructionRequest([item], [], "elsewhere")).IsValid.Should().BeFalse();
        validator.Validate(new AcceptReconstructionRequest([new AcceptedItem("", Guid.Empty)], [], AcceptTargets.Current)).Errors.Should().HaveCount(2);
    }

    [Fact]
    public async Task The_photo_provider_adds_openings_and_stamps_its_source()
    {
        var provider = new PhotoReconstructionProvider();
        var target = RoomShapes.Rectangle(5000, 4000) with { Source = new GeometrySource("manual", 1) };

        var result = await provider.ReconstructAsync(new PhotoReconstructionInput(target, [RoomShapes.Door("pd1", "w1", 500)]), _ct);

        result.IsSuccess.Should().BeTrue();
        result.Value.Geometry!.Source.Should().Be(new GeometrySource("photo", PhotoReconstructionProvider.Version));
        result.Value.Geometry.Openings.Should().ContainSingle(o => o.Id == "pd1");
        provider.CanReconstruct(new ManualReconstructionInput(target)).Should().BeFalse();
    }

    [Fact]
    public async Task The_photo_provider_refuses_openings_that_do_not_fit()
    {
        var result = await new PhotoReconstructionProvider().ReconstructAsync(
            new PhotoReconstructionInput(RoomShapes.Rectangle(5000, 4000), [RoomShapes.Door("pd1", "w1", 4800)]), _ct);

        result.IsSuccess.Should().BeFalse();
        result.Error!.FieldErrors!.Should().ContainKey("openings");
    }

    [Fact]
    public void A_check_with_empty_optional_fields_round_trips_through_its_stored_json()
    {
        var check = new CheckResult(1, Spacecraft.Domain.Reconstructions.CheckVerdict.NotEnough,
            [new PhotoCheck(Guid.NewGuid(), "w1", false, null, [PhotoCheckRules.Codes.Unreadable])],
            [new CheckAdvice(PhotoCheckRules.Codes.NoUsablePhotos, true, null, null)]);

        var read = ReconstructionDocuments.Read<CheckResult>(ReconstructionDocuments.Serialize(check));

        read.Advice.Should().Equal(check.Advice);
        read.Photos.Single().Quality.Should().BeNull();
        FluentActions.Invoking(() => ReconstructionDocuments.Read<CheckResult>("{\"schemaVersion\":1,\"verdict\":\"ready\",\"photos\":[],\"advice\":[],\"extra\":1}"))
            .Should().Throw<System.Text.Json.JsonException>("stored documents are read strictly");
    }

    [Fact]
    public void Boxes_are_clamped_and_measured()
    {
        var box = new PhotoBox(-0.1, 0.5, 0.5, 0.7).Normalised();

        box.Should().Be(new PhotoBox(0, 0.5, 0.4, 0.5));
        box.Right.Should().Be(0.4);
        box.IntersectionArea(new PhotoBox(0.2, 0.6, 1, 1)).Should().BeApproximately(0.2 * 0.4, 1e-9);
        box.IntersectionArea(new PhotoBox(0.5, 0, 0.1, 0.1)).Should().Be(0);
        box.Contains(0.1, 0.9).Should().BeTrue();
    }
}
