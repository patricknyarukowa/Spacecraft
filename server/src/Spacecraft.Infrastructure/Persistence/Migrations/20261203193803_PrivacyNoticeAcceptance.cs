using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Spacecraft.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class PrivacyNoticeAcceptance : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "PrivacyNoticeAcceptedAt",
                table: "Users",
                type: "datetimeoffset",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "PrivacyNoticeVersion",
                table: "Users",
                type: "int",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "PrivacyNoticeAcceptedAt",
                table: "Users");

            migrationBuilder.DropColumn(
                name: "PrivacyNoticeVersion",
                table: "Users");
        }
    }
}
