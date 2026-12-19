using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;
using Spacecraft.Application.Catalogue;
using Spacecraft.Application.Common;
using Spacecraft.Application.Geometry;
using Spacecraft.Application.Reconstructions;
using Spacecraft.Domain.Auth;
using Spacecraft.Infrastructure.Admin;
using Spacecraft.Infrastructure.Audit;
using Spacecraft.Infrastructure.Auth;
using Spacecraft.Infrastructure.Catalogue;
using Spacecraft.Infrastructure.Configuration;
using Spacecraft.Infrastructure.Email;
using Spacecraft.Infrastructure.Identity;
using Spacecraft.Infrastructure.Imaging;
using Spacecraft.Infrastructure.Maintenance;
using Spacecraft.Infrastructure.Persistence;
using Spacecraft.Infrastructure.Projects;
using Spacecraft.Infrastructure.Projects.PlanRecognition;
using Spacecraft.Infrastructure.Reconstructions;
using Spacecraft.Infrastructure.Reconstructions.Vision;
using Spacecraft.Infrastructure.Storage;

namespace Spacecraft.Infrastructure;

public static class DependencyInjection
{
    public const string ConnectionStringName = "Default";

    public static IServiceCollection AddInfrastructure(this IServiceCollection services, IConfiguration configuration)
    {
        // Resolved lazily so tooling that builds the host without secrets (OpenAPI document generation,
        // `dotnet ef`) still works; the first real database use fails fast with a clear message instead.
        services.AddDbContext<AppDbContext>(options =>
        {
            var connectionString = configuration.GetConnectionString(ConnectionStringName);
            if (string.IsNullOrWhiteSpace(connectionString))
            {
                throw new InvalidOperationException(
                    $"Connection string '{ConnectionStringName}' is not configured. In development run " +
                    "scripts/dev-up.ps1, which stores it in user-secrets.");
            }

            options.UseSqlServer(connectionString, sql =>
            {
                sql.EnableRetryOnFailure(maxRetryCount: 5, maxRetryDelay: TimeSpan.FromSeconds(10), errorNumbersToAdd: null);
                sql.MigrationsHistoryTable("__EFMigrationsHistory", "dbo");
            });
            options.AddInterceptors(IsolationLevelReset.Instance);
        });

        // Hosts with requests (the API) register their own ICurrentUser first; everything else has no user.
        services.TryAddSingleton<ICurrentUser>(NoCurrentUser.Instance);
        services.AddSingleton(TimeProvider.System);
        services.AddMemoryCache();
        services.AddHealthChecks()
            .AddDbContextCheck<AppDbContext>(name: "database", tags: [HealthTags.Ready]);

        AddSettings(services, configuration);
        AddIdentity(services, configuration);
        AddAuthServices(services);
        AddEmail(services);
        AddStorage(services, configuration);
        AddAdmin(services);
        services.AddScoped<ProjectService>();
        services.AddScoped<PhotoService>();
        services.AddScoped<FloorPlanService>();
        services.AddSingleton<PlanRecognitionGate>();
        services.AddScoped<WallTextureService>();
        services.AddScoped<DesignService>();
        services.AddScoped<HouseService>();

        // Reconstruction providers (CLAUDE.md section 4): the editor's manual plans and rooms from photos; ARCore later.
        services.AddSingleton<IRoomReconstructionProvider, ManualReconstructionProvider>();
        services.AddSingleton<IRoomReconstructionProvider, PhotoReconstructionProvider>();
        services.AddSingleton<RoomReconstruction>();
        AddReconstructions(services, configuration);
        AddMaintenance(services);
        return services;
    }

    private static void AddSettings(IServiceCollection services, IConfiguration configuration)
    {
        services.AddOptions<JwtSettings>().Bind(configuration.GetSection(JwtSettings.Section)).ValidateDataAnnotations().ValidateOnStart();
        services.AddSingleton<IValidateOptions<JwtSettings>, JwtSettingsValidator>();
        services.AddOptions<AuthSettings>().Bind(configuration.GetSection(AuthSettings.Section)).ValidateDataAnnotations().ValidateOnStart();
        services.AddOptions<TwoFactorSettings>().Bind(configuration.GetSection(TwoFactorSettings.Section)).ValidateDataAnnotations().ValidateOnStart();
        services.AddSingleton<IValidateOptions<TwoFactorSettings>, TwoFactorSettingsValidator>();
        services.AddOptions<AppSettings>().Bind(configuration.GetSection(AppSettings.Section)).ValidateDataAnnotations().ValidateOnStart();
        services.AddSingleton<IValidateOptions<AppSettings>, AppSettingsValidator>();
        services.AddOptions<EmailSettings>().Bind(configuration.GetSection(EmailSettings.Section)).ValidateDataAnnotations().ValidateOnStart();
        services.AddOptions<SeedAdminSettings>().Bind(configuration.GetSection(SeedAdminSettings.Section));
        services.AddOptions<SeedCatalogueSettings>().Bind(configuration.GetSection(SeedCatalogueSettings.Section)).ValidateDataAnnotations().ValidateOnStart();
        services.AddOptions<StorageSettings>().Bind(configuration.GetSection(StorageSettings.Section)).ValidateDataAnnotations().ValidateOnStart();
        services.AddSingleton<IValidateOptions<StorageSettings>, StorageSettingsValidator>();
        services.AddOptions<DataProtectionSettings>().Bind(configuration.GetSection(DataProtectionSettings.Section)).ValidateOnStart();
        services.AddSingleton<IValidateOptions<DataProtectionSettings>, DataProtectionSettingsValidator>();
        services.AddOptions<MaintenanceSettings>().Bind(configuration.GetSection(MaintenanceSettings.Section)).ValidateDataAnnotations().ValidateOnStart();
        services.AddOptions<PlanRecognitionSettings>().Bind(configuration.GetSection(PlanRecognitionSettings.Section)).ValidateDataAnnotations().ValidateOnStart();
        services.AddOptions<RateLimitSettings>().Bind(configuration.GetSection(RateLimitSettings.Section)).ValidateDataAnnotations().ValidateOnStart();
    }

    private static void AddIdentity(IServiceCollection services, IConfiguration configuration)
    {
        // Production keeps the key ring in Blob, encrypted by Key Vault (ADR-030); development uses the local ring.
        services.AddDataProtection()
            .SetApplicationName("Spacecraft")
            .UseConfiguredKeyRing(configuration.GetSection(DataProtectionSettings.Section).Get<DataProtectionSettings>() ?? new());

        services.AddIdentityCore<AppUser>(options =>
            {
                // Length plus the breach check only; no composition rules (CLAUDE.md section 3, NIST 800-63B).
                options.Password.RequiredLength = PasswordRules.MinLength;
                options.Password.RequiredUniqueChars = 1;
                options.Password.RequireDigit = false;
                options.Password.RequireLowercase = false;
                options.Password.RequireUppercase = false;
                options.Password.RequireNonAlphanumeric = false;

                options.User.RequireUniqueEmail = true;
                options.User.AllowedUserNameCharacters = string.Empty; // the user name is the email; validated as an email
                options.SignIn.RequireConfirmedEmail = true;

                options.Lockout.AllowedForNewUsers = true;
                options.Lockout.MaxFailedAccessAttempts = LockoutPolicy.MaxFailedAttempts;
                options.Lockout.DefaultLockoutTimeSpan = LockoutPolicy.BaseDuration;

                options.Stores.MaxLengthForKeys = 128;
                options.Tokens.EmailConfirmationTokenProvider = EmailConfirmationTokenProvider.ProviderName;
            })
            .AddRoles<AppRole>()
            .AddEntityFrameworkStores<AppDbContext>()
            .AddDefaultTokenProviders()
            .AddTokenProvider<EmailConfirmationTokenProvider>(EmailConfirmationTokenProvider.ProviderName)
            .AddPasswordValidator<PolicyPasswordValidator>();

        services.AddOptions<PasswordHasherOptions>()
            .Configure<IOptions<AuthSettings>>((hasher, auth) => hasher.IterationCount = auth.Value.PasswordHashIterations);
        services.AddOptions<DataProtectionTokenProviderOptions>()
            .Configure<IOptions<AuthSettings>>((tokens, auth) => tokens.TokenLifespan = TimeSpan.FromMinutes(auth.Value.PasswordResetMinutes));
        services.AddOptions<EmailConfirmationTokenProviderOptions>()
            .Configure<IOptions<AuthSettings>>((tokens, auth) => tokens.TokenLifespan = TimeSpan.FromHours(auth.Value.EmailConfirmationHours));
    }

    private static void AddAuthServices(IServiceCollection services)
    {
        services.AddSingleton<JwtTokenService>();
        services.AddSingleton<UserSessionCache>();
        services.AddSingleton<EmailRateLimiter>();
        services.AddSingleton<CommonPasswordList>();
        services.AddScoped<AuditWriter>();
        services.AddScoped<RefreshTokenService>();
        services.AddScoped<FailedPasswordCounter>();
        services.AddScoped<AuthService>();
        services.AddScoped<AccountService>();
        services.AddSingleton<TotpSecretProtector>();
        services.AddScoped<SessionIssuer>();
        services.AddScoped<TwoFactorService>();

        // Fixed outbound host (A10 SSRF rule); short timeout because registration waits on it.
        services.AddHttpClient<IBreachedPasswordChecker, HibpBreachedPasswordChecker>(client =>
        {
            client.BaseAddress = HibpBreachedPasswordChecker.BaseAddress;
            client.Timeout = TimeSpan.FromSeconds(2);
            client.DefaultRequestHeaders.UserAgent.ParseAdd("Spacecraft-PasswordCheck/1.0");
        });
    }

    private static void AddStorage(IServiceCollection services, IConfiguration configuration)
    {
        services.AddSingleton<MediaUrlSigner>();
        var provider = configuration.GetSection(StorageSettings.Section).GetValue<StorageProvider?>(nameof(StorageSettings.Provider)) ?? StorageProvider.Local;
        if (provider == StorageProvider.Azure)
        {
            services.AddSingleton<IFileStorage, AzureBlobFileStorage>();
        }
        else
        {
            services.AddSingleton<IFileStorage, LocalFileStorage>();
        }

        // Production replaces this with a real scanner (SECURITY.md section 4); there is no silent default there.
        services.AddSingleton<IMalwareScanner, NoOpMalwareScanner>();
        services.AddSingleton<IImageProcessor, MagickImageProcessor>();
        services.AddSingleton<IGlbInspector, GlbInspector>();
        services.AddScoped<StorageDeletionProcessor>();
        services.AddHostedService<StorageDeletionWorker>();
    }

    private static void AddAdmin(IServiceCollection services)
    {
        services.AddScoped<AdminUserService>();
        services.AddScoped<AuditLogQueryService>();
        services.AddScoped<CatalogueService>();
        services.AddScoped<CatalogueListService>();
        services.AddScoped<RoomTemplateService>();
    }

    private static void AddReconstructions(IServiceCollection services, IConfiguration configuration)
    {
        services.AddOptions<ReconstructionSettings>().Bind(configuration.GetSection(ReconstructionSettings.Section)).ValidateDataAnnotations().ValidateOnStart();

        // Chosen from the validated options when first used, not from raw configuration here, so every configuration
        // source counts. The fake is refused outside Development and Testing by ReconstructionSettingsValidator.
        services.AddSingleton<FakeRoomVision>();
        services.AddSingleton<OnnxRoomVision>();
        services.AddSingleton<IRoomVision>(ChooseVision);
        services.AddSingleton<IRoomVisionStartup>(sp => (IRoomVisionStartup)ChooseVision(sp));

        services.AddScoped<ReconstructionService>();
        services.AddScoped<ReconstructionProcessor>();
        services.AddHostedService<ReconstructionStartup>();
        services.AddHostedService<ReconstructionWorker>();
    }

    private static IRoomVision ChooseVision(IServiceProvider services) =>
        services.GetRequiredService<IOptions<ReconstructionSettings>>().Value.Vision == VisionProvider.Fake
            ? services.GetRequiredService<FakeRoomVision>()
            : services.GetRequiredService<OnnxRoomVision>();

    private static void AddMaintenance(IServiceCollection services)
    {
        services.AddScoped<MaintenanceRunner>();
        services.AddScoped<SoftDeletePurgeJob>();
        services.AddScoped<ReconstructionCleanupJob>();
        services.AddScoped<TokenCleanupJob>();
        services.AddScoped<AuditRetentionJob>();
        services.AddScoped<OrphanBlobSweepJob>();
        services.AddHostedService<MaintenanceWorker>();
    }

    private static void AddEmail(IServiceCollection services)
    {
        services.AddSingleton<EmailTemplates>();
        services.AddSingleton<EmailOutbox>();
        services.AddSingleton<SmtpEmailSender>();
        services.AddSingleton<IEmailSender, QueuedEmailSender>();
        services.AddHostedService<EmailDispatcher>();
    }
}

public static class HealthTags
{
    public const string Ready = "ready";
}
