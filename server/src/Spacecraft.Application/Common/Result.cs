using System.Diagnostics.CodeAnalysis;

namespace Spacecraft.Application.Common;

/// <summary>Category of a failed use case; the API maps each kind to one HTTP status (PLAN §4.1).</summary>
public enum ErrorKind
{
    Validation,
    NotFound,
    Conflict,
    Forbidden,
    PreconditionFailed,

    /// <summary>A conditional request was required (no <c>If-Match</c>): 428.</summary>
    PreconditionRequired,
    Unauthorized,
    TooManyRequests,
}

/// <summary>
/// A use-case failure. <see cref="Code"/> is a stable machine-readable identifier;
/// <see cref="Message"/> is safe to show to the caller (never contains secrets or internals).
/// </summary>
public sealed record AppError(ErrorKind Kind, string Code, string Message)
{
    public IReadOnlyDictionary<string, string[]>? FieldErrors { get; init; }

    /// <summary>For a 412 on a save of several parts: which parts were changed elsewhere (as <c>kind:id</c>).</summary>
    public IReadOnlyList<string>? Stale { get; init; }

    public static AppError NotFound(string code = "not_found", string message = "The resource was not found.") =>
        new(ErrorKind.NotFound, code, message);

    public static AppError Conflict(string code, string message) => new(ErrorKind.Conflict, code, message);

    public static AppError Forbidden(string code = "forbidden", string message = "You do not have permission to do that.") =>
        new(ErrorKind.Forbidden, code, message);

    public static AppError PreconditionFailed(
        string code = "precondition_failed",
        string message = "The resource has changed since it was loaded.") =>
        new(ErrorKind.PreconditionFailed, code, message);

    public static AppError PreconditionRequired(string message = "Send the version you loaded (If-Match) so changes made elsewhere aren't overwritten.") =>
        new(ErrorKind.PreconditionRequired, "precondition_required", message);

    public static AppError Validation(
        IReadOnlyDictionary<string, string[]> fieldErrors,
        string message = "One or more fields are invalid.") =>
        new(ErrorKind.Validation, "validation_failed", message) { FieldErrors = fieldErrors };

    /// <summary>A single-field validation failure.</summary>
    public static AppError Validation(string field, string message) =>
        Validation(new Dictionary<string, string[]> { [field] = [message] });

    public static AppError Unauthorized(string code, string message) => new(ErrorKind.Unauthorized, code, message);

    public static AppError TooManyRequests(string message = "Too many attempts. Please wait a few minutes and try again.") =>
        new(ErrorKind.TooManyRequests, "too_many_requests", message);
}

/// <summary>Outcome of a use case with no payload. Factories live here (not on the generic type) per CA1000.</summary>
public class Result
{
    protected Result(AppError? error) => Error = error;

    public AppError? Error { get; }

    [MemberNotNullWhen(false, nameof(Error))]
    public bool IsSuccess => Error is null;

    public static Result Success() => new(null);

    public static Result Failure(AppError error) => new(error ?? throw new ArgumentNullException(nameof(error)));

    public static Result<T> Success<T>(T value) => new(value);

    public static Result<T> Failure<T>(AppError error) => new(error ?? throw new ArgumentNullException(nameof(error)));

    public static implicit operator Result(AppError error) => Failure(error);
}

/// <summary>Outcome of a use case returning <typeparamref name="T"/> on success.</summary>
public sealed class Result<T> : Result
{
    private readonly T? _value;

    internal Result(T value) : base(null) => _value = value;

    internal Result(AppError error) : base(error) { }

    /// <summary>The success value. Throws if the result is a failure; check <see cref="Result.IsSuccess"/> first.</summary>
    public T Value => IsSuccess ? _value! : throw new InvalidOperationException("Cannot read the value of a failed result.");

    public static implicit operator Result<T>(T value) => new(value);

    public static implicit operator Result<T>(AppError error) => new(error ?? throw new ArgumentNullException(nameof(error)));
}
