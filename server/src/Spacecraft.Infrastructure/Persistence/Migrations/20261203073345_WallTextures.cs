using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Spacecraft.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class WallTextures : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "WallTextures",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    RoomId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    PhotoId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    OwnerId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    WallId = table.Column<string>(type: "varchar(16)", unicode: false, maxLength: 16, nullable: false),
                    StorageKey = table.Column<string>(type: "nvarchar(512)", maxLength: 512, nullable: false),
                    CornersJson = table.Column<string>(type: "varchar(400)", unicode: false, maxLength: 400, nullable: false),
                    Width = table.Column<int>(type: "int", nullable: false),
                    Height = table.Column<int>(type: "int", nullable: false),
                    CreatedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_WallTextures", x => x.Id);
                    table.ForeignKey(
                        name: "FK_WallTextures_Photos_PhotoId",
                        column: x => x.PhotoId,
                        principalTable: "Photos",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_WallTextures_Rooms_RoomId",
                        column: x => x.RoomId,
                        principalTable: "Rooms",
                        principalColumn: "Id");
                });

            migrationBuilder.CreateIndex(
                name: "IX_WallTextures_OwnerId",
                table: "WallTextures",
                column: "OwnerId");

            migrationBuilder.CreateIndex(
                name: "IX_WallTextures_PhotoId",
                table: "WallTextures",
                column: "PhotoId");

            migrationBuilder.CreateIndex(
                name: "IX_WallTextures_RoomId_WallId",
                table: "WallTextures",
                columns: new[] { "RoomId", "WallId" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_WallTextures_StorageKey",
                table: "WallTextures",
                column: "StorageKey");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "WallTextures");
        }
    }
}
