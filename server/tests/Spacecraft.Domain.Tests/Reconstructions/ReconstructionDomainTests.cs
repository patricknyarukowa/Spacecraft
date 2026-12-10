using Spacecraft.Domain.Geometry;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Reconstructions;

namespace Spacecraft.Domain.Tests.Reconstructions;

public sealed class ReconstructionDomainTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 10, 9, 0, 0, TimeSpan.Zero);
    private static readonly Guid Owner = new("0193a4f0-0000-7000-8000-0000000000aa");

    private static Room NewRoom()
    {
        var project = Project.Create(Owner, "Flat", ProjectType.Room, null, Now);
        return Room.Create(project, "Bedroom", 0, 0, RoomGeometryJson.Validate(RoomRules.DefaultGeometry()), null, Now);
    }

    private static Reconstruction NewJob(int photos = 3) => Reconstruction.Create(NewRoom(), "{\"schemaVersion\":1}", photos, Now);

    /// <summary>The worker's claim is SQL; tests stand in for it.</summary>
    private static void Claim(Reconstruction job, ReconstructionStatus status)
    {
        typeof(Reconstruction).GetProperty(nameof(Reconstruction.Status))!.SetValue(job, status);
        typeof(Reconstruction).GetProperty(nameof(Reconstruction.Attempts))!.SetValue(job, 1);
        typeof(Reconstruction).GetProperty(nameof(Reconstruction.LeaseUntil))!.SetValue(job, Now.AddMinutes(3));
    }

    [Fact]
    public void A_new_job_is_queued_for_its_room_and_owner()
    {
        var room = NewRoom();
        var job = Reconstruction.Create(room, "{}", 4, Now);

        job.Status.Should().Be(ReconstructionStatus.Queued);
        job.RoomId.Should().Be(room.Id);
        job.OwnerId.Should().Be(Owner);
        job.ProgressTotal.Should().Be(4);
        job.IsRunning.Should().BeTrue();
        job.IsFinished.Should().BeFalse();
        job.ExpiresAt.Should().BeNull();
    }

    [Theory]
    [InlineData(0)]
    [InlineData(ReconstructionRules.MaxPhotos + 1)]
    public void A_job_needs_one_to_thirty_photos(int photos) =>
        FluentActions.Invoking(() => NewJob(photos)).Should().Throw<ArgumentOutOfRangeException>();

    [Fact]
    public void An_oversized_input_is_refused() =>
        FluentActions.Invoking(() => Reconstruction.Create(NewRoom(), new string('x', ReconstructionRules.MaxInputJsonBytes + 1), 1, Now))
            .Should().Throw<ArgumentException>();

    [Fact]
    public void A_ready_check_queues_the_build_and_a_warning_waits_for_the_user()
    {
        var ready = NewJob();
        Claim(ready, ReconstructionStatus.Checking);
        ready.CompleteCheck(CheckVerdict.Ready, "{}", Now.AddMinutes(1));
        ready.Status.Should().Be(ReconstructionStatus.BuildQueued);
        ready.LeaseUntil.Should().BeNull();
        ready.Attempts.Should().Be(0);
        ready.ExpiresAt.Should().BeNull();

        var warned = NewJob();
        Claim(warned, ReconstructionStatus.Checking);
        warned.CompleteCheck(CheckVerdict.Warnings, "{}", Now.AddMinutes(1));
        warned.Status.Should().Be(ReconstructionStatus.NeedsAttention);
        warned.CanBuild.Should().BeTrue();
        warned.ExpiresAt.Should().Be(Now.AddMinutes(1) + ReconstructionRules.WaitingLifetime);
        warned.RequestBuild(Now.AddMinutes(2));
        warned.Status.Should().Be(ReconstructionStatus.BuildQueued);
        warned.ExpiresAt.Should().BeNull();
    }

    [Fact]
    public void Not_enough_photos_cannot_be_built()
    {
        var job = NewJob();
        Claim(job, ReconstructionStatus.Checking);
        job.CompleteCheck(CheckVerdict.NotEnough, "{}", Now);

        job.CanBuild.Should().BeFalse();
        FluentActions.Invoking(() => job.RequestBuild(Now)).Should().Throw<InvalidOperationException>();
    }

    [Fact]
    public void A_build_proposes_then_accepting_clears_what_it_said_about_the_home()
    {
        var job = NewJob();
        Claim(job, ReconstructionStatus.Checking);
        job.CompleteCheck(CheckVerdict.Ready, "{\"check\":1}", Now);
        Claim(job, ReconstructionStatus.Building);
        job.ReportProgress("detecting", 1, 3, Now.AddMinutes(5), Now);
        job.LeaseUntil.Should().Be(Now.AddMinutes(5));
        job.CompleteBuild("{\"proposal\":1}", Now.AddMinutes(1));

        job.Status.Should().Be(ReconstructionStatus.Proposed);
        job.ProposalJson.Should().NotBeNull();
        job.ExpiresAt.Should().Be(Now.AddMinutes(1) + ReconstructionRules.WaitingLifetime);

        job.Accept(Now.AddMinutes(2));
        job.Status.Should().Be(ReconstructionStatus.Accepted);
        job.CheckJson.Should().BeNull();
        job.ProposalJson.Should().BeNull();
        job.ExpiresAt.Should().BeNull();
        job.IsFinished.Should().BeTrue();
    }

    [Fact]
    public void Steps_happen_only_from_the_right_state()
    {
        var job = NewJob();
        FluentActions.Invoking(() => job.CompleteCheck(CheckVerdict.Ready, "{}", Now)).Should().Throw<InvalidOperationException>();
        FluentActions.Invoking(() => job.CompleteBuild("{}", Now)).Should().Throw<InvalidOperationException>();
        FluentActions.Invoking(() => job.Accept(Now)).Should().Throw<InvalidOperationException>();
        FluentActions.Invoking(() => job.Expire(Now)).Should().Throw<InvalidOperationException>();
        FluentActions.Invoking(() => job.ReportProgress("x", 0, 1, Now, Now)).Should().Throw<InvalidOperationException>();
    }

    [Fact]
    public void Cancelling_is_idempotent_and_failing_a_finished_job_is_refused()
    {
        var job = NewJob();
        job.Cancel(Now).Should().BeTrue();
        job.Status.Should().Be(ReconstructionStatus.Cancelled);
        job.Cancel(Now).Should().BeFalse();
        FluentActions.Invoking(() => job.Fail("timeout", Now)).Should().Throw<InvalidOperationException>();
    }

    [Fact]
    public void A_failure_records_its_code_and_drops_results()
    {
        var job = NewJob();
        Claim(job, ReconstructionStatus.Checking);
        job.Fail("timeout", Now);

        job.Status.Should().Be(ReconstructionStatus.Failed);
        job.ErrorCode.Should().Be("timeout");
        job.LeaseUntil.Should().BeNull();
        FluentActions.Invoking(() => NewJob().Fail(new string('x', ReconstructionRules.ErrorCodeMaxLength + 1), Now)).Should().Throw<ArgumentOutOfRangeException>();
    }

    [Fact]
    public void A_waiting_proposal_expires()
    {
        var job = NewJob();
        Claim(job, ReconstructionStatus.Checking);
        job.CompleteCheck(CheckVerdict.Warnings, "{}", Now);
        job.Expire(Now.AddDays(8));

        job.Status.Should().Be(ReconstructionStatus.Expired);
        job.CheckJson.Should().BeNull();
    }

    [Fact]
    public void Oversized_results_are_refused()
    {
        var job = NewJob();
        Claim(job, ReconstructionStatus.Checking);
        FluentActions.Invoking(() => job.CompleteCheck(CheckVerdict.Ready, new string('x', ReconstructionRules.MaxCheckJsonBytes + 1), Now))
            .Should().Throw<ArgumentException>();
        FluentActions.Invoking(() => job.CompleteCheck((CheckVerdict)9, "{}", Now)).Should().Throw<ArgumentOutOfRangeException>();
    }

    [Fact]
    public void Every_status_is_running_waiting_or_finished()
    {
        foreach (var status in Enum.GetValues<ReconstructionStatus>())
        {
            var groups = new[] { ReconstructionRules.Running.Contains(status), ReconstructionRules.Waiting.Contains(status), ReconstructionRules.IsFinished(status) };
            groups.Count(g => g).Should().Be(1, $"{status} belongs to exactly one group");
        }
    }
}
