using Spacecraft.Application.Common;

namespace Spacecraft.Application.Tests.Common;

public sealed class ResultTests
{
    [Fact]
    public void Success_has_no_error()
    {
        var result = Result.Success();

        result.IsSuccess.Should().BeTrue();
        result.Error.Should().BeNull();
    }

    [Fact]
    public void Generic_success_exposes_value()
    {
        Result<int> result = 42;

        result.IsSuccess.Should().BeTrue();
        result.Value.Should().Be(42);
    }

    [Fact]
    public void Failure_exposes_error_and_hides_value()
    {
        Result<string> result = AppError.NotFound();

        result.IsSuccess.Should().BeFalse();
        result.Error!.Kind.Should().Be(ErrorKind.NotFound);
        var read = () => result.Value;
        read.Should().Throw<InvalidOperationException>();
    }

    [Fact]
    public void Failure_requires_an_error()
    {
        var act = () => Result.Failure(null!);

        act.Should().Throw<ArgumentNullException>();
    }

    [Fact]
    public void Validation_error_carries_field_errors()
    {
        var error = AppError.Validation(new Dictionary<string, string[]> { ["name"] = ["Required."] });

        error.Kind.Should().Be(ErrorKind.Validation);
        error.Code.Should().Be("validation_failed");
        error.FieldErrors.Should().ContainKey("name");
    }

    [Theory]
    [InlineData(ErrorKind.Conflict)]
    [InlineData(ErrorKind.Forbidden)]
    [InlineData(ErrorKind.PreconditionFailed)]
    public void Factory_helpers_set_the_expected_kind(ErrorKind kind)
    {
        var error = kind switch
        {
            ErrorKind.Conflict => AppError.Conflict("dup", "Duplicate."),
            ErrorKind.Forbidden => AppError.Forbidden(),
            _ => AppError.PreconditionFailed(),
        };

        error.Kind.Should().Be(kind);
        error.Message.Should().NotBeNullOrWhiteSpace();
    }
}
