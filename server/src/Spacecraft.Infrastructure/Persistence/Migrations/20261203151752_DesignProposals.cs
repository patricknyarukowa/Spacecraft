using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Spacecraft.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class DesignProposals : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<Guid>(
                name: "DuplicatedFromId",
                table: "Designs",
                type: "uniqueidentifier",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "DesignThumbnails",
                columns: table => new
                {
                    DesignId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    OwnerId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    StorageKey = table.Column<string>(type: "nvarchar(512)", maxLength: 512, nullable: false),
                    Width = table.Column<int>(type: "int", nullable: false),
                    Height = table.Column<int>(type: "int", nullable: false),
                    RenderedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_DesignThumbnails", x => x.DesignId);
                    table.ForeignKey(
                        name: "FK_DesignThumbnails_Designs_DesignId",
                        column: x => x.DesignId,
                        principalTable: "Designs",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "IX_DesignThumbnails_OwnerId",
                table: "DesignThumbnails",
                column: "OwnerId");

            migrationBuilder.CreateIndex(
                name: "IX_DesignThumbnails_StorageKey",
                table: "DesignThumbnails",
                column: "StorageKey");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "DesignThumbnails");

            migrationBuilder.DropColumn(
                name: "DuplicatedFromId",
                table: "Designs");
        }
    }
}
