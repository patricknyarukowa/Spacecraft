using System.Net.Http.Headers;
using Spacecraft.Api.IntegrationTests.Infrastructure;

namespace Spacecraft.Api.IntegrationTests.Admin;

public sealed record SignedIn(HttpClient Client, string Token, TestAccount Account);

public static class AdminTestHelpers
{
    public static async Task<SignedIn> SignInAsync(ApiFactory factory, bool admin)
    {
        var account = await TestAccounts.CreateAsync(factory, admin: admin);
        var client = factory.CreateClient();
        var session = await TestAccounts.LoginMobileAsync(client, account);
        return new SignedIn(client, session.AccessToken, account);
    }

    public static Task<HttpResponseMessage> Send(this SignedIn who, HttpMethod method, string path, object? body = null) =>
        TestAccounts.SendWithTokenAsync(who.Client, method, path, who.Token, body);

    public static Task<HttpResponseMessage> Get(this SignedIn who, string path) => who.Send(HttpMethod.Get, path);

    public static async Task<HttpResponseMessage> Upload(this SignedIn who, string path, byte[] content, string fileName = "file.bin", string contentType = "application/octet-stream")
    {
        using var request = new HttpRequestMessage(HttpMethod.Put, path) { Content = TestFiles.Form(content, fileName, contentType) };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", who.Token);
        return await who.Client.SendAsync(request, TestContext.Current.CancellationToken);
    }
}
