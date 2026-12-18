using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Spacecraft.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class HouseEditor : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "PlanRotationDeg",
                table: "Rooms",
                type: "int",
                nullable: false,
                defaultValue: 0);

            migrationBuilder.AddColumn<Guid>(
                name: "HouseVersionId",
                table: "Designs",
                type: "uniqueidentifier",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "HouseLayouts",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    ProjectId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    OwnerId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    LayoutJson = table.Column<string>(type: "nvarchar(max)", maxLength: 131072, nullable: false),
                    SchemaVersion = table.Column<int>(type: "int", nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    RowVersion = table.Column<byte[]>(type: "rowversion", rowVersion: true, nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_HouseLayouts", x => x.Id);
                    table.ForeignKey(
                        name: "FK_HouseLayouts_Projects_ProjectId",
                        column: x => x.ProjectId,
                        principalTable: "Projects",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "HouseVersions",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    ProjectId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    OwnerId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    Name = table.Column<string>(type: "nvarchar(100)", maxLength: 100, nullable: false),
                    IsCurrentState = table.Column<bool>(type: "bit", nullable: false),
                    FinishesJson = table.Column<string>(type: "nvarchar(max)", maxLength: 4096, nullable: false),
                    DuplicatedFromId = table.Column<Guid>(type: "uniqueidentifier", nullable: true),
                    CreatedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    RowVersion = table.Column<byte[]>(type: "rowversion", rowVersion: true, nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_HouseVersions", x => x.Id);
                    table.ForeignKey(
                        name: "FK_HouseVersions_Projects_ProjectId",
                        column: x => x.ProjectId,
                        principalTable: "Projects",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "HouseVersionThumbnails",
                columns: table => new
                {
                    HouseVersionId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    OwnerId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    StorageKey = table.Column<string>(type: "nvarchar(512)", maxLength: 512, nullable: false),
                    Width = table.Column<int>(type: "int", nullable: false),
                    Height = table.Column<int>(type: "int", nullable: false),
                    RenderedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_HouseVersionThumbnails", x => x.HouseVersionId);
                    table.ForeignKey(
                        name: "FK_HouseVersionThumbnails_HouseVersions_HouseVersionId",
                        column: x => x.HouseVersionId,
                        principalTable: "HouseVersions",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.AddCheckConstraint(
                name: "CK_Rooms_PlanRotationDeg",
                table: "Rooms",
                sql: "[PlanRotationDeg] IN (0, 90, 180, 270)");

            migrationBuilder.CreateIndex(
                name: "IX_Designs_HouseVersionId",
                table: "Designs",
                column: "HouseVersionId");

            migrationBuilder.CreateIndex(
                name: "IX_Designs_RoomId_HouseVersionId",
                table: "Designs",
                columns: new[] { "RoomId", "HouseVersionId" },
                unique: true,
                filter: "[HouseVersionId] IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "IX_HouseLayouts_OwnerId",
                table: "HouseLayouts",
                column: "OwnerId");

            migrationBuilder.CreateIndex(
                name: "IX_HouseLayouts_ProjectId",
                table: "HouseLayouts",
                column: "ProjectId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_HouseVersions_OwnerId",
                table: "HouseVersions",
                column: "OwnerId");

            migrationBuilder.CreateIndex(
                name: "IX_HouseVersions_ProjectId_CreatedAt",
                table: "HouseVersions",
                columns: new[] { "ProjectId", "CreatedAt" });

            migrationBuilder.CreateIndex(
                name: "IX_HouseVersions_ProjectId_CurrentState",
                table: "HouseVersions",
                column: "ProjectId",
                unique: true,
                filter: "[IsCurrentState] = 1");

            migrationBuilder.CreateIndex(
                name: "IX_HouseVersionThumbnails_OwnerId",
                table: "HouseVersionThumbnails",
                column: "OwnerId");

            migrationBuilder.CreateIndex(
                name: "IX_HouseVersionThumbnails_StorageKey",
                table: "HouseVersionThumbnails",
                column: "StorageKey");

            migrationBuilder.AddForeignKey(
                name: "FK_Designs_HouseVersions_HouseVersionId",
                table: "Designs",
                column: "HouseVersionId",
                principalTable: "HouseVersions",
                principalColumn: "Id");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "FK_Designs_HouseVersions_HouseVersionId",
                table: "Designs");

            migrationBuilder.DropTable(
                name: "HouseLayouts");

            migrationBuilder.DropTable(
                name: "HouseVersionThumbnails");

            migrationBuilder.DropTable(
                name: "HouseVersions");

            migrationBuilder.DropCheckConstraint(
                name: "CK_Rooms_PlanRotationDeg",
                table: "Rooms");

            migrationBuilder.DropIndex(
                name: "IX_Designs_HouseVersionId",
                table: "Designs");

            migrationBuilder.DropIndex(
                name: "IX_Designs_RoomId_HouseVersionId",
                table: "Designs");

            migrationBuilder.DropColumn(
                name: "PlanRotationDeg",
                table: "Rooms");

            migrationBuilder.DropColumn(
                name: "HouseVersionId",
                table: "Designs");
        }
    }
}
