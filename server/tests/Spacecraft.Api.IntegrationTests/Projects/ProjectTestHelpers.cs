using System.Net;
using System.Net.Http.Headers;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Spacecraft.Api.IntegrationTests.Admin;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Application.Auth;
using Spacecraft.Application.Projects;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Users;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Api.IntegrationTests.Projects;

public static class ProjectTestHelpers
{
    public static Task<SignedIn> SignInUserAsync(ApiFactory factory) => AdminTestHelpers.SignInAsync(factory, admin: false);

    public static async Task GiveConsentAsync(this SignedIn who)
    {
        using var response = await who.Send(HttpMethod.Post, "/api/v1/account/photo-consent", new PhotoConsentRequest(PrivacyNotice.CurrentPhotoNoticeVersion));
        response.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    public static async Task<ProjectResponse> CreateProjectAsync(this SignedIn who, ProjectType type = ProjectType.House, string? name = null, Guid? templateId = null)
    {
        using var response = await who.Send(HttpMethod.Post, "/api/v1/projects",
            new CreateProjectRequest(name ?? "Project " + Guid.NewGuid().ToString("N")[..8], type, "A description", templateId));
        response.StatusCode.Should().Be(HttpStatusCode.Created, await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        return await response.ReadAsync<ProjectResponse>();
    }

    public static async Task<RoomResponse> CreateRoomAsync(this SignedIn who, Guid projectId, string name = "Kitchen", int floorLevel = 0, Guid? templateId = null)
    {
        using var response = await who.Send(HttpMethod.Post, $"/api/v1/projects/{projectId}/rooms", new CreateRoomRequest(name, floorLevel, templateId));
        response.StatusCode.Should().Be(HttpStatusCode.Created, await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        return await response.ReadAsync<RoomResponse>();
    }

    public static async Task<HttpResponseMessage> UploadPhotoAsync(this SignedIn who, Guid roomId, byte[] content, string fileName = "kitchen.jpg", string contentType = "image/jpeg")
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, $"/api/v1/rooms/{roomId}/photos") { Content = TestFiles.Form(content, fileName, contentType) };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", who.Token);
        return await who.Client.SendAsync(request, TestContext.Current.CancellationToken);
    }

    public static async Task<PhotoResponse> AddPhotoAsync(this SignedIn who, Guid roomId, byte[]? content = null)
    {
        using var response = await who.UploadPhotoAsync(roomId, content ?? TestFiles.JpegWithGps(320, 240));
        response.StatusCode.Should().Be(HttpStatusCode.Created, await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        return await response.ReadAsync<PhotoResponse>();
    }

    public static async Task<HttpResponseMessage> UploadFloorPlanAsync(this SignedIn who, Guid projectId, byte[] content, string fileName = "plan.png", string contentType = "image/png")
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, $"/api/v1/projects/{projectId}/floor-plans") { Content = TestFiles.Form(content, fileName, contentType) };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", who.Token);
        return await who.Client.SendAsync(request, TestContext.Current.CancellationToken);
    }

    public static async Task<FloorPlanResponse> AddFloorPlanAsync(this SignedIn who, Guid projectId, byte[]? content = null)
    {
        using var response = await who.UploadFloorPlanAsync(projectId, content ?? TestFiles.Png(800, 600));
        response.StatusCode.Should().Be(HttpStatusCode.Created, await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        return await response.ReadAsync<FloorPlanResponse>();
    }

    public static async Task<DesignSummary> DuplicateDesignAsync(this SignedIn who, Guid designId, string name = "Proposal A")
    {
        using var response = await who.Send(HttpMethod.Post, $"/api/v1/designs/{designId}/duplicate", new DuplicateDesignRequest(name));
        response.StatusCode.Should().Be(HttpStatusCode.Created, await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        return await response.ReadAsync<DesignSummary>();
    }

    public static async Task<HttpResponseMessage> UploadDesignThumbnailAsync(this SignedIn who, Guid designId, byte[] content, string fileName = "render.png", string contentType = "image/png")
    {
        using var request = new HttpRequestMessage(HttpMethod.Put, $"/api/v1/designs/{designId}/thumbnail") { Content = TestFiles.Form(content, fileName, contentType) };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", who.Token);
        return await who.Client.SendAsync(request, TestContext.Current.CancellationToken);
    }

    public static async Task<DesignSummary> SetDesignThumbnailAsync(this SignedIn who, Guid designId, byte[]? content = null)
    {
        using var response = await who.UploadDesignThumbnailAsync(designId, content ?? TestFiles.Png(640, 400));
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        return await response.ReadAsync<DesignSummary>();
    }

    /// <summary>Corners covering the whole photo, in the required order (top-left, top-right, bottom-right, bottom-left).</summary>
    public static readonly IReadOnlyList<TexturePoint> WholePhoto = [new(0, 0), new(1, 0), new(1, 1), new(0, 1)];

    public static async Task<WallTextureResponse> AddWallTextureAsync(this SignedIn who, Guid photoId, string wallId, IReadOnlyList<TexturePoint>? corners = null)
    {
        using var response = await who.Send(HttpMethod.Post, $"/api/v1/photos/{photoId}/wall-textures", new CreateWallTextureRequest(wallId, corners ?? WholePhoto));
        response.StatusCode.Should().Be(HttpStatusCode.Created, await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        return await response.ReadAsync<WallTextureResponse>();
    }

    /// <summary>GET that must succeed, read as <typeparamref name="T"/>.</summary>
    public static async Task<T> GetAsync<T>(this SignedIn who, string path)
    {
        using var response = await who.Send(HttpMethod.Get, path);
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        return await response.ReadAsync<T>();
    }

    public static async Task<HttpResponseMessage> SendWithIfMatch(this SignedIn who, HttpMethod method, string path, object body, string version)
    {
        using var request = new HttpRequestMessage(method, path) { Content = System.Net.Http.Json.JsonContent.Create(body, options: TestAccounts.Json) };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", who.Token);
        request.Headers.TryAddWithoutValidation("If-Match", $"\"{version}\"");
        return await who.Client.SendAsync(request, TestContext.Current.CancellationToken);
    }

    /// <summary>
    /// Raw database access for setup and assertions. The scope has no HTTP request, so the Owner filter hides every
    /// row: callers use <c>IgnoreQueryFilters()</c> deliberately.
    /// </summary>
    public static async Task<T> WithDbAsync<T>(this ApiFactory factory, Func<AppDbContext, Task<T>> work)
    {
        ArgumentNullException.ThrowIfNull(factory);
        ArgumentNullException.ThrowIfNull(work);
        await using var scope = factory.Services.CreateAsyncScope();
        return await work(scope.ServiceProvider.GetRequiredService<AppDbContext>());
    }

    public static Task WithDbAsync(this ApiFactory factory, Func<AppDbContext, Task> work) =>
        factory.WithDbAsync<bool>(async db =>
        {
            await work(db);
            return true;
        });

    public static Task<Project> ProjectRowAsync(this ApiFactory factory, Guid id) =>
        factory.WithDbAsync(db => db.Projects.IgnoreQueryFilters().AsNoTracking().SingleAsync(p => p.Id == id, TestContext.Current.CancellationToken));
}
