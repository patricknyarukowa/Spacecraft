using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Spacecraft.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class FloorPlans : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<Guid>(
                name: "FloorPlanId",
                table: "Rooms",
                type: "uniqueidentifier",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "PlanXMm",
                table: "Rooms",
                type: "int",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "PlanYMm",
                table: "Rooms",
                type: "int",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "FloorPlans",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    ProjectId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    OwnerId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    StorageKey = table.Column<string>(type: "nvarchar(512)", maxLength: 512, nullable: false),
                    ThumbnailKey = table.Column<string>(type: "nvarchar(512)", maxLength: 512, nullable: false),
                    OriginalFileName = table.Column<string>(type: "nvarchar(100)", maxLength: 100, nullable: false),
                    SizeBytes = table.Column<long>(type: "bigint", nullable: false),
                    Width = table.Column<int>(type: "int", nullable: false),
                    Height = table.Column<int>(type: "int", nullable: false),
                    Sha256 = table.Column<string>(type: "char(64)", unicode: false, fixedLength: true, maxLength: 64, nullable: false),
                    ScaleAX = table.Column<double>(type: "float", nullable: true),
                    ScaleAY = table.Column<double>(type: "float", nullable: true),
                    ScaleBX = table.Column<double>(type: "float", nullable: true),
                    ScaleBY = table.Column<double>(type: "float", nullable: true),
                    ScaleLengthMm = table.Column<int>(type: "int", nullable: true),
                    Rotation = table.Column<int>(type: "int", nullable: false),
                    FloorLevel = table.Column<int>(type: "int", nullable: false),
                    DraftJson = table.Column<string>(type: "nvarchar(max)", maxLength: 65536, nullable: false),
                    UploadedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    RowVersion = table.Column<byte[]>(type: "rowversion", rowVersion: true, nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_FloorPlans", x => x.Id);
                    table.ForeignKey(
                        name: "FK_FloorPlans_Projects_ProjectId",
                        column: x => x.ProjectId,
                        principalTable: "Projects",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "IX_Rooms_FloorPlanId",
                table: "Rooms",
                column: "FloorPlanId");

            migrationBuilder.CreateIndex(
                name: "IX_FloorPlans_OwnerId",
                table: "FloorPlans",
                column: "OwnerId");

            migrationBuilder.CreateIndex(
                name: "IX_FloorPlans_ProjectId_UploadedAt",
                table: "FloorPlans",
                columns: new[] { "ProjectId", "UploadedAt" });

            migrationBuilder.CreateIndex(
                name: "IX_FloorPlans_StorageKey",
                table: "FloorPlans",
                column: "StorageKey");

            migrationBuilder.AddForeignKey(
                name: "FK_Rooms_FloorPlans_FloorPlanId",
                table: "Rooms",
                column: "FloorPlanId",
                principalTable: "FloorPlans",
                principalColumn: "Id");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "FK_Rooms_FloorPlans_FloorPlanId",
                table: "Rooms");

            migrationBuilder.DropTable(
                name: "FloorPlans");

            migrationBuilder.DropIndex(
                name: "IX_Rooms_FloorPlanId",
                table: "Rooms");

            migrationBuilder.DropColumn(
                name: "FloorPlanId",
                table: "Rooms");

            migrationBuilder.DropColumn(
                name: "PlanXMm",
                table: "Rooms");

            migrationBuilder.DropColumn(
                name: "PlanYMm",
                table: "Rooms");
        }
    }
}
