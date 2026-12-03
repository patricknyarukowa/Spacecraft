using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Spacecraft.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class Designs : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "RecentColoursJson",
                table: "Projects",
                type: "varchar(200)",
                unicode: false,
                maxLength: 200,
                nullable: false,
                defaultValue: "[]");

            migrationBuilder.AddColumn<int>(
                name: "ElevationMm",
                table: "CatalogueItems",
                type: "int",
                nullable: false,
                defaultValue: 0);

            migrationBuilder.CreateTable(
                name: "Designs",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    RoomId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    OwnerId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    Name = table.Column<string>(type: "nvarchar(100)", maxLength: 100, nullable: false),
                    IsCurrentState = table.Column<bool>(type: "bit", nullable: false),
                    SceneJson = table.Column<string>(type: "nvarchar(max)", maxLength: 262144, nullable: false),
                    SceneSchemaVersion = table.Column<int>(type: "int", nullable: false),
                    CreatedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    RowVersion = table.Column<byte[]>(type: "rowversion", rowVersion: true, nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_Designs", x => x.Id);
                    table.ForeignKey(
                        name: "FK_Designs_Rooms_RoomId",
                        column: x => x.RoomId,
                        principalTable: "Rooms",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "IX_Designs_OwnerId",
                table: "Designs",
                column: "OwnerId");

            migrationBuilder.CreateIndex(
                name: "IX_Designs_RoomId_CreatedAt",
                table: "Designs",
                columns: new[] { "RoomId", "CreatedAt" });

            migrationBuilder.CreateIndex(
                name: "IX_Designs_RoomId_CurrentState",
                table: "Designs",
                column: "RoomId",
                unique: true,
                filter: "[IsCurrentState] = 1");

            // Every existing room gets its current-state design (new rooms get one when they are created). Static SQL
            // with no input; the scene literal is SceneDocumentJson.Serialize(SceneLimits.Empty()), pinned by a test.
            migrationBuilder.Sql("""
                INSERT INTO [Designs] ([Id], [RoomId], [OwnerId], [Name], [IsCurrentState], [SceneJson], [SceneSchemaVersion], [CreatedAt], [UpdatedAt])
                SELECT NEWID(), r.[Id], r.[OwnerId], N'Current state', 1,
                    N'{"schemaVersion":1,"finishes":{"wallDefault":{"kind":"photo","colour":"#F2EEE8","sheen":"matte"},"walls":{},"floor":{"materialId":"oak","rotationDeg":0},"ceiling":{"colour":"#FFFFFF"}},"items":[],"lighting":{"mode":"day"}}',
                    1, SYSDATETIMEOFFSET(), SYSDATETIMEOFFSET()
                FROM [Rooms] r
                WHERE NOT EXISTS (SELECT 1 FROM [Designs] d WHERE d.[RoomId] = r.[Id] AND d.[IsCurrentState] = 1);
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "Designs");

            migrationBuilder.DropColumn(
                name: "RecentColoursJson",
                table: "Projects");

            migrationBuilder.DropColumn(
                name: "ElevationMm",
                table: "CatalogueItems");
        }
    }
}
