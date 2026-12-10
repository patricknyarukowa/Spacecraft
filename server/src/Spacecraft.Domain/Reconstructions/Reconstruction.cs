using Spacecraft.Domain.Common;
using Spacecraft.Domain.Projects;

namespace Spacecraft.Domain.Reconstructions;

/// <summary>
/// Where a rooms-from-photos job is (PLAN section 15.4). Workers move a job from <see cref="Queued"/> to
/// <see cref="Checking"/> and from <see cref="BuildQueued"/> to <see cref="Building"/> with an atomic claim; every other
/// change goes through <see cref="Reconstruction"/>.
/// </summary>
public enum ReconstructionStatus
{
    Queued = 1,
    Checking = 2,
    NeedsAttention = 3,
    BuildQueued = 4,
    Building = 5,
    Proposed = 6,
    Accepted = 7,
    Failed = 8,
    Cancelled = 9,
    Expired = 10,
}

/// <summary>The photo check's verdict (ADR-112).</summary>
public enum CheckVerdict
{
    Ready = 1,
    Warnings = 2,
    NotEnough = 3,
}

public static class ReconstructionRules
{
    public const int MinPhotos = 1;
    public const int MaxPhotos = 30;

    /// <summary>Jobs waiting for or using a worker, per user (PLAN section 15.4).</summary>
    public const int MaxRunningPerUser = 2;

    /// <summary>Jobs started per user in a rolling 24 hours.</summary>
    public const int MaxStartsPerDay = 20;

    /// <summary>A claim whose lease ran out (the instance died) is retried once, then the job fails.</summary>
    public const int MaxAttempts = 2;

    public const int StepMaxLength = 32;
    public const int ErrorCodeMaxLength = 40;
    public const int MaxInputJsonBytes = 64 * 1024;
    public const int MaxCheckJsonBytes = 64 * 1024;
    public const int MaxProposalJsonBytes = 256 * 1024;

    /// <summary>Checks and proposals not acted on expire after this (they describe the inside of a home).</summary>
    public static readonly TimeSpan WaitingLifetime = TimeSpan.FromDays(7);

    /// <summary>Finished jobs are deleted after this.</summary>
    public static readonly TimeSpan FinishedRetention = TimeSpan.FromDays(30);

    /// <summary>Holding a worker or waiting for one: at most one per room, <see cref="MaxRunningPerUser"/> per user.</summary>
    public static readonly IReadOnlySet<ReconstructionStatus> Running = new HashSet<ReconstructionStatus>
    {
        ReconstructionStatus.Queued, ReconstructionStatus.Checking, ReconstructionStatus.BuildQueued, ReconstructionStatus.Building,
    };

    /// <summary>Waiting for the user; a new job for the room replaces these.</summary>
    public static readonly IReadOnlySet<ReconstructionStatus> Waiting = new HashSet<ReconstructionStatus>
    {
        ReconstructionStatus.NeedsAttention, ReconstructionStatus.Proposed,
    };

    public static bool IsFinished(ReconstructionStatus status) => !Running.Contains(status) && !Waiting.Contains(status);
}

/// <summary>
/// A rooms-from-photos job for one room (PLAN section 15, ADR-108). The input, check result and proposal are JSON
/// documents owned by Application; this entity guards the state machine. Proposals and check results describe the
/// inside of someone's home, so they are cleared when the job is cancelled, accepted or expires.
/// </summary>
public sealed class Reconstruction : IOwned
{
    private Reconstruction() { }

    public Guid Id { get; private set; }

    public Guid RoomId { get; private set; }

    public Guid OwnerId { get; private set; }

    public ReconstructionStatus Status { get; private set; }

    public CheckVerdict? Verdict { get; private set; }

    /// <summary>The step being worked on, for the progress bar ("checking", "detecting").</summary>
    public string? Step { get; private set; }

    public int ProgressDone { get; private set; }

    public int ProgressTotal { get; private set; }

    public string InputJson { get; private set; } = string.Empty;

    public string? CheckJson { get; private set; }

    public string? ProposalJson { get; private set; }

    public string? ErrorCode { get; private set; }

    /// <summary>Claims of the current stage; set by the worker's claim.</summary>
    public int Attempts { get; private set; }

    /// <summary>Until when the claiming worker owns the job; set by the claim, extended as it reports progress.</summary>
    public DateTimeOffset? LeaseUntil { get; private set; }

    public DateTimeOffset CreatedAt { get; private set; }

    public DateTimeOffset UpdatedAt { get; private set; }

    /// <summary>When a waiting job expires (NeedsAttention or Proposed); null otherwise.</summary>
    public DateTimeOffset? ExpiresAt { get; private set; }

    public byte[] RowVersion { get; private set; } = [];

    public bool IsRunning => ReconstructionRules.Running.Contains(Status);

    public bool IsFinished => ReconstructionRules.IsFinished(Status);

    /// <summary>A check with warnings can be built anyway; "not enough" can't (ADR-112).</summary>
    public bool CanBuild => Status == ReconstructionStatus.NeedsAttention && Verdict == CheckVerdict.Warnings;

    public static Reconstruction Create(Room room, string inputJson, int photoCount, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(room);
        ArgumentException.ThrowIfNullOrWhiteSpace(inputJson);
        ArgumentOutOfRangeException.ThrowIfLessThan(photoCount, ReconstructionRules.MinPhotos);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(photoCount, ReconstructionRules.MaxPhotos);
        if (System.Text.Encoding.UTF8.GetByteCount(inputJson) > ReconstructionRules.MaxInputJsonBytes)
        {
            throw new ArgumentException("The job input is too large.", nameof(inputJson));
        }

        return new Reconstruction
        {
            Id = Ids.New(now),
            RoomId = room.Id,
            OwnerId = room.OwnerId,
            Status = ReconstructionStatus.Queued,
            Step = "queued",
            ProgressTotal = photoCount,
            InputJson = inputJson,
            CreatedAt = now,
            UpdatedAt = now,
        };
    }

    /// <summary>The worker reports progress; the lease is extended so a long, healthy job isn't taken for dead.</summary>
    public void ReportProgress(string step, int done, int total, DateTimeOffset leaseUntil, DateTimeOffset now)
    {
        Require(ReconstructionStatus.Checking, ReconstructionStatus.Building);
        ArgumentException.ThrowIfNullOrWhiteSpace(step);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(step.Length, ReconstructionRules.StepMaxLength);
        ArgumentOutOfRangeException.ThrowIfNegative(done);
        ArgumentOutOfRangeException.ThrowIfLessThan(total, done);
        Step = step;
        ProgressDone = done;
        ProgressTotal = total;
        LeaseUntil = leaseUntil;
        UpdatedAt = now;
    }

    /// <summary>
    /// Records the photo check. A ready set goes straight on to building; otherwise the job waits for the user, who can
    /// build anyway (warnings) or start again with other photos.
    /// </summary>
    public void CompleteCheck(CheckVerdict verdict, string checkJson, DateTimeOffset now)
    {
        Require(ReconstructionStatus.Checking);
        if (!Enum.IsDefined(verdict))
        {
            throw new ArgumentOutOfRangeException(nameof(verdict));
        }

        CheckSize(checkJson, ReconstructionRules.MaxCheckJsonBytes, nameof(checkJson));
        Verdict = verdict;
        CheckJson = checkJson;
        EndClaim(now);
        if (verdict == CheckVerdict.Ready)
        {
            Status = ReconstructionStatus.BuildQueued;
            Step = "queued";
        }
        else
        {
            Status = ReconstructionStatus.NeedsAttention;
            Step = "check";
            ExpiresAt = now + ReconstructionRules.WaitingLifetime;
        }
    }

    /// <summary>The user chose Build anyway after a check with warnings.</summary>
    public void RequestBuild(DateTimeOffset now)
    {
        if (!CanBuild)
        {
            throw new InvalidOperationException($"Job {Id} can't be built from {Status} ({Verdict}).");
        }

        Status = ReconstructionStatus.BuildQueued;
        Step = "queued";
        ExpiresAt = null;
        UpdatedAt = now;
    }

    public void CompleteBuild(string proposalJson, DateTimeOffset now)
    {
        Require(ReconstructionStatus.Building);
        CheckSize(proposalJson, ReconstructionRules.MaxProposalJsonBytes, nameof(proposalJson));
        ProposalJson = proposalJson;
        EndClaim(now);
        Status = ReconstructionStatus.Proposed;
        Step = "review";
        ExpiresAt = now + ReconstructionRules.WaitingLifetime;
    }

    /// <summary>The user accepted the proposal; what it described now lives in the room and its design.</summary>
    public void Accept(DateTimeOffset now)
    {
        Require(ReconstructionStatus.Proposed);
        Finish(ReconstructionStatus.Accepted, null, now);
    }

    public void Fail(string errorCode, DateTimeOffset now)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(errorCode);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(errorCode.Length, ReconstructionRules.ErrorCodeMaxLength);
        if (IsFinished)
        {
            throw new InvalidOperationException($"Job {Id} is already {Status}.");
        }

        Finish(ReconstructionStatus.Failed, errorCode, now);
    }

    /// <summary>Cancelled by the user, or replaced by a newer job for the room. No-op when already finished.</summary>
    public bool Cancel(DateTimeOffset now)
    {
        if (IsFinished)
        {
            return false;
        }

        Finish(ReconstructionStatus.Cancelled, null, now);
        return true;
    }

    /// <summary>A check or proposal left waiting past <see cref="ExpiresAt"/>.</summary>
    public void Expire(DateTimeOffset now)
    {
        Require(ReconstructionStatus.NeedsAttention, ReconstructionStatus.Proposed);
        Finish(ReconstructionStatus.Expired, null, now);
    }

    private void Finish(ReconstructionStatus status, string? errorCode, DateTimeOffset now)
    {
        Status = status;
        ErrorCode = errorCode;
        Step = null;
        CheckJson = null;
        ProposalJson = null;
        ExpiresAt = null;
        EndClaim(now);
    }

    private void EndClaim(DateTimeOffset now)
    {
        LeaseUntil = null;
        Attempts = 0;
        UpdatedAt = now;
    }

    private void Require(params ReconstructionStatus[] allowed)
    {
        if (!allowed.Contains(Status))
        {
            throw new InvalidOperationException($"Job {Id} is {Status}, not {string.Join(" or ", allowed)}.");
        }
    }

    private static void CheckSize(string json, int maxBytes, string name)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(json, name);
        if (System.Text.Encoding.UTF8.GetByteCount(json) > maxBytes)
        {
            throw new ArgumentException($"The document is larger than {maxBytes / 1024} KB.", name);
        }
    }
}
