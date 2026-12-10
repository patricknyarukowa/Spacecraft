using System.ComponentModel.DataAnnotations;
using Microsoft.Extensions.Options;

namespace Spacecraft.Infrastructure.Reconstructions;

public enum VisionProvider
{
    /// <summary>OWLv2 on ONNX Runtime with OpenCvSharp statistics: the real thing.</summary>
    Onnx = 1,

    /// <summary>Deterministic stand-in for CI and E2E; refused outside Development and Testing.</summary>
    Fake = 2,
}

/// <summary>Rooms from photos (PLAN section 15.4, ADR-113).</summary>
public sealed class ReconstructionSettings
{
    public const string Section = "Reconstruction";

    /// <summary>
    /// Off by default. In Production, on with missing or mismatched model files fails start-up; elsewhere the feature
    /// reports itself unavailable.
    /// </summary>
    public bool Enabled { get; init; }

    public VisionProvider Vision { get; init; } = VisionProvider.Onnx;

    /// <summary>
    /// Folder holding the files listed in <c>models/manifest.json</c>. Development: <c>.data/models</c> (written by
    /// scripts/export-models.ps1). Production: the private models container mounted read-only (PRODUCTION.md).
    /// </summary>
    public string? ModelsPath { get; init; }

    /// <summary>Jobs one instance runs at once; each detection already uses several CPU threads.</summary>
    [Range(1, 4)]
    public int MaxConcurrentJobs { get; init; } = 1;

    /// <summary>How often an idle worker looks for jobs; 0 disables the worker (tests run it directly).</summary>
    [Range(0, 60)]
    public int PollSeconds { get; init; } = 3;

    /// <summary>A claim lasts this long without progress before another instance may take the job over.</summary>
    [Range(30, 3600)]
    public int LeaseSeconds { get; init; } = 180;

    /// <summary>Time limit for analysing one photo (decode plus model).</summary>
    [Range(5, 600)]
    public int PhotoTimeoutSeconds { get; init; } = 90;

    /// <summary>Time limit for a whole stage of a job.</summary>
    [Range(1, 120)]
    public int JobDeadlineMinutes { get; init; } = 20;

    /// <summary>Minimum detection score (sigmoid of the OWLv2 logit); 0.3 was used in the spike.</summary>
    [Range(0.05, 0.95)]
    public double DetectionThreshold { get; init; } = 0.3;

    /// <summary>Threads per model run; 0 lets ONNX Runtime choose (all cores).</summary>
    [Range(0, 64)]
    public int IntraOpThreads { get; init; }
}

/// <summary>The fake vision is refused outside Development and Testing (PLAN section 15.8).</summary>
public sealed class ReconstructionSettingsValidator(bool allowFake) : IValidateOptions<ReconstructionSettings>
{
    public ValidateOptionsResult Validate(string? name, ReconstructionSettings options)
    {
        ArgumentNullException.ThrowIfNull(options);
        if (!Enum.IsDefined(options.Vision))
        {
            return ValidateOptionsResult.Fail("Reconstruction:Vision must be Onnx or Fake.");
        }

        if (options.Vision == VisionProvider.Fake && !allowFake)
        {
            return ValidateOptionsResult.Fail("Reconstruction:Vision=Fake is only allowed in Development and Testing.");
        }

        if (options.Enabled && options.Vision == VisionProvider.Onnx && string.IsNullOrWhiteSpace(options.ModelsPath))
        {
            return ValidateOptionsResult.Fail("Reconstruction:ModelsPath is required when the feature is enabled.");
        }

        return ValidateOptionsResult.Success;
    }
}
