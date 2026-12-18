using FluentValidation;
using Microsoft.OpenApi;
using Spacecraft.Application.Common;

namespace Spacecraft.Api.Common;

/// <summary>Maps use-case results to HTTP (PLAN section 4.1): one error kind, one status, always ProblemDetails.</summary>
public static class ResultHttpExtensions
{
    public static IResult ToProblem(this AppError error)
    {
        ArgumentNullException.ThrowIfNull(error);
        var status = error.Kind switch
        {
            ErrorKind.Validation => StatusCodes.Status400BadRequest,
            ErrorKind.Unauthorized => StatusCodes.Status401Unauthorized,
            ErrorKind.Forbidden => StatusCodes.Status403Forbidden,
            ErrorKind.NotFound => StatusCodes.Status404NotFound,
            ErrorKind.Conflict => StatusCodes.Status409Conflict,
            ErrorKind.PreconditionFailed => StatusCodes.Status412PreconditionFailed,
            ErrorKind.PreconditionRequired => StatusCodes.Status428PreconditionRequired,
            ErrorKind.TooManyRequests => StatusCodes.Status429TooManyRequests,
            _ => StatusCodes.Status500InternalServerError,
        };

        var extensions = new Dictionary<string, object?> { ["code"] = error.Code };
        if (error.Stale is { Count: > 0 } stale)
        {
            extensions["stale"] = stale;
        }
        return error.FieldErrors is { Count: > 0 } fields
            ? TypedResults.ValidationProblem(
                fields.ToDictionary(f => f.Key, f => f.Value),
                detail: error.Message,
                extensions: extensions)
            : TypedResults.Problem(detail: error.Message, statusCode: status, extensions: extensions);
    }

    public static IResult ToHttp(this Result result, Func<IResult> onSuccess)
    {
        ArgumentNullException.ThrowIfNull(result);
        ArgumentNullException.ThrowIfNull(onSuccess);
        return result.IsSuccess ? onSuccess() : result.Error.ToProblem();
    }

    public static IResult ToHttp<T>(this Result<T> result, Func<T, IResult> onSuccess)
    {
        ArgumentNullException.ThrowIfNull(result);
        ArgumentNullException.ThrowIfNull(onSuccess);
        return result.IsSuccess ? onSuccess(result.Value) : result.Error.ToProblem();
    }
}

/// <summary>Runs the FluentValidation validator for <typeparamref name="T"/> before the endpoint (server-side validation, A03).</summary>
public sealed class ValidationFilter<T> : IEndpointFilter where T : class
{
    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        ArgumentNullException.ThrowIfNull(context);
        ArgumentNullException.ThrowIfNull(next);
        var argument = context.Arguments.OfType<T>().FirstOrDefault();
        if (argument is null)
        {
            return AppError.Validation("body", "A request body is required.").ToProblem();
        }

        var validator = context.HttpContext.RequestServices.GetRequiredService<IValidator<T>>();
        var result = await validator.ValidateAsync(argument, context.HttpContext.RequestAborted);
        if (result.IsValid)
        {
            return await next(context);
        }

        var errors = result.Errors
            .GroupBy(e => char.ToLowerInvariant(e.PropertyName[0]) + e.PropertyName[1..])
            .ToDictionary(g => g.Key, g => g.Select(e => e.ErrorMessage).Distinct().ToArray());
        return AppError.Validation(errors).ToProblem();
    }
}

public static class EndpointBuilderExtensions
{
    public static RouteHandlerBuilder Validate<T>(this RouteHandlerBuilder builder) where T : class =>
        builder.AddEndpointFilter<ValidationFilter<T>>().ProducesValidationProblem();
}

public static class HttpContextExtensions
{
    /// <summary>Client IP (after trusted forwarded headers) and user agent, for sessions and the audit log.</summary>
    public static RequestContext ToRequestContext(this HttpContext http)
    {
        ArgumentNullException.ThrowIfNull(http);
        var userAgent = http.Request.Headers.UserAgent.ToString();
        return new RequestContext(http.Connection.RemoteIpAddress?.ToString(), string.IsNullOrWhiteSpace(userAgent) ? null : userAgent);
    }

    /// <summary>The authenticated user's id from the <c>sub</c> claim. Only call on endpoints that require authentication.</summary>
    public static Guid UserId(this HttpContext http)
    {
        ArgumentNullException.ThrowIfNull(http);
        var sub = http.User.FindFirst("sub")?.Value;
        return Guid.TryParse(sub, out var id) ? id : throw new InvalidOperationException("The request has no authenticated user.");
    }
}

public static class OpenApiDocumentationExtensions
{
    /// <summary>
    /// Documents an optional JSON request body for a handler that reads its body by hand. Unlike <c>Accepts()</c>,
    /// this adds no content-type routing constraint, so requests without a body still reach the endpoint.
    /// </summary>
    public static TBuilder WithOptionalJsonBody<TBuilder, TBody>(this TBuilder builder)
        where TBuilder : IEndpointConventionBuilder =>
        builder.AddOpenApiOperationTransformer(async (operation, context, cancellationToken) =>
        {
            var name = typeof(TBody).Name;
            var schema = await context.GetOrCreateSchemaAsync(typeof(TBody), null, cancellationToken);
            context.Document?.AddComponent(name, schema);
            operation.RequestBody = new OpenApiRequestBody
            {
                Required = false,
                Content = new Dictionary<string, OpenApiMediaType>
                {
                    ["application/json"] = new() { Schema = new OpenApiSchemaReference(name, context.Document) },
                },
            };
        });
}
