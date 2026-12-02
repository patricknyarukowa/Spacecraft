using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

#pragma warning disable CA1814 // Prefer jagged arrays over multidimensional

namespace Spacecraft.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class CatalogueAndTemplates : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "CatalogueItems",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    Name = table.Column<string>(type: "nvarchar(100)", maxLength: 100, nullable: false),
                    Category = table.Column<string>(type: "nvarchar(20)", maxLength: 20, nullable: false),
                    WidthMm = table.Column<int>(type: "int", nullable: false),
                    DepthMm = table.Column<int>(type: "int", nullable: false),
                    HeightMm = table.Column<int>(type: "int", nullable: false),
                    MinScale = table.Column<decimal>(type: "decimal(4,2)", precision: 4, scale: 2, nullable: false),
                    MaxScale = table.Column<decimal>(type: "decimal(4,2)", precision: 4, scale: 2, nullable: false),
                    ModelKey = table.Column<string>(type: "nvarchar(512)", maxLength: 512, nullable: true),
                    ModelBytes = table.Column<long>(type: "bigint", nullable: true),
                    ThumbnailKey = table.Column<string>(type: "nvarchar(512)", maxLength: 512, nullable: true),
                    VariantsJson = table.Column<string>(type: "nvarchar(4000)", maxLength: 4000, nullable: false),
                    Licence = table.Column<string>(type: "nvarchar(20)", maxLength: 20, nullable: false),
                    Attribution = table.Column<string>(type: "nvarchar(300)", maxLength: 300, nullable: true),
                    SourceUrl = table.Column<string>(type: "nvarchar(500)", maxLength: 500, nullable: true),
                    IsActive = table.Column<bool>(type: "bit", nullable: false),
                    CreatedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    RowVersion = table.Column<byte[]>(type: "rowversion", rowVersion: true, nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_CatalogueItems", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "RoomTemplates",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    Name = table.Column<string>(type: "nvarchar(100)", maxLength: 100, nullable: false),
                    Description = table.Column<string>(type: "nvarchar(500)", maxLength: 500, nullable: true),
                    GeometryJson = table.Column<string>(type: "nvarchar(max)", maxLength: 65536, nullable: false),
                    ThumbnailKey = table.Column<string>(type: "nvarchar(512)", maxLength: 512, nullable: true),
                    IsBuiltIn = table.Column<bool>(type: "bit", nullable: false),
                    IsActive = table.Column<bool>(type: "bit", nullable: false),
                    CreatedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_RoomTemplates", x => x.Id);
                });

            migrationBuilder.InsertData(
                table: "RoomTemplates",
                columns: new[] { "Id", "CreatedAt", "Description", "GeometryJson", "IsActive", "IsBuiltIn", "Name", "ThumbnailKey", "UpdatedAt" },
                values: new object[,]
                {
                    { new Guid("0193a4f0-0000-7000-8000-000000000101"), new DateTimeOffset(new DateTime(2026, 12, 2, 0, 0, 0, 0, DateTimeKind.Unspecified), new TimeSpan(0, 0, 0, 0, 0)), "A plain 4 × 3 m room. Adjust the walls to match yours.", "{\"schemaVersion\":1,\"source\":{\"provider\":\"manual\",\"providerVersion\":1},\"ceilingHeightMm\":2500,\"corners\":[{\"id\":\"c1\",\"x\":0,\"y\":0},{\"id\":\"c2\",\"x\":4000,\"y\":0},{\"id\":\"c3\",\"x\":4000,\"y\":3000},{\"id\":\"c4\",\"x\":0,\"y\":3000}],\"walls\":[{\"id\":\"w1\",\"from\":\"c1\",\"to\":\"c2\",\"thicknessMm\":100},{\"id\":\"w2\",\"from\":\"c2\",\"to\":\"c3\",\"thicknessMm\":100},{\"id\":\"w3\",\"from\":\"c3\",\"to\":\"c4\",\"thicknessMm\":100},{\"id\":\"w4\",\"from\":\"c4\",\"to\":\"c1\",\"thicknessMm\":100}],\"openings\":[]}", true, true, "Rectangle", null, new DateTimeOffset(new DateTime(2026, 12, 2, 0, 0, 0, 0, DateTimeKind.Unspecified), new TimeSpan(0, 0, 0, 0, 0)) },
                    { new Guid("0193a4f0-0000-7000-8000-000000000102"), new DateTimeOffset(new DateTime(2026, 12, 2, 0, 0, 0, 0, DateTimeKind.Unspecified), new TimeSpan(0, 0, 0, 0, 0)), "A 5 × 4 m room with a 2 × 1.5 m notch.", "{\"schemaVersion\":1,\"source\":{\"provider\":\"manual\",\"providerVersion\":1},\"ceilingHeightMm\":2500,\"corners\":[{\"id\":\"c1\",\"x\":0,\"y\":0},{\"id\":\"c2\",\"x\":5000,\"y\":0},{\"id\":\"c3\",\"x\":5000,\"y\":2500},{\"id\":\"c4\",\"x\":3000,\"y\":2500},{\"id\":\"c5\",\"x\":3000,\"y\":4000},{\"id\":\"c6\",\"x\":0,\"y\":4000}],\"walls\":[{\"id\":\"w1\",\"from\":\"c1\",\"to\":\"c2\",\"thicknessMm\":100},{\"id\":\"w2\",\"from\":\"c2\",\"to\":\"c3\",\"thicknessMm\":100},{\"id\":\"w3\",\"from\":\"c3\",\"to\":\"c4\",\"thicknessMm\":100},{\"id\":\"w4\",\"from\":\"c4\",\"to\":\"c5\",\"thicknessMm\":100},{\"id\":\"w5\",\"from\":\"c5\",\"to\":\"c6\",\"thicknessMm\":100},{\"id\":\"w6\",\"from\":\"c6\",\"to\":\"c1\",\"thicknessMm\":100}],\"openings\":[]}", true, true, "L-shape", null, new DateTimeOffset(new DateTime(2026, 12, 2, 0, 0, 0, 0, DateTimeKind.Unspecified), new TimeSpan(0, 0, 0, 0, 0)) },
                    { new Guid("0193a4f0-0000-7000-8000-000000000103"), new DateTimeOffset(new DateTime(2026, 12, 2, 0, 0, 0, 0, DateTimeKind.Unspecified), new TimeSpan(0, 0, 0, 0, 0)), "3.6 × 3.2 m with a door and a window.", "{\"schemaVersion\":1,\"source\":{\"provider\":\"manual\",\"providerVersion\":1},\"ceilingHeightMm\":2500,\"corners\":[{\"id\":\"c1\",\"x\":0,\"y\":0},{\"id\":\"c2\",\"x\":3600,\"y\":0},{\"id\":\"c3\",\"x\":3600,\"y\":3200},{\"id\":\"c4\",\"x\":0,\"y\":3200}],\"walls\":[{\"id\":\"w1\",\"from\":\"c1\",\"to\":\"c2\",\"thicknessMm\":100},{\"id\":\"w2\",\"from\":\"c2\",\"to\":\"c3\",\"thicknessMm\":100},{\"id\":\"w3\",\"from\":\"c3\",\"to\":\"c4\",\"thicknessMm\":100},{\"id\":\"w4\",\"from\":\"c4\",\"to\":\"c1\",\"thicknessMm\":100}],\"openings\":[{\"id\":\"d1\",\"wallId\":\"w1\",\"type\":\"door\",\"offsetMm\":300,\"widthMm\":820,\"heightMm\":2040,\"sillMm\":0,\"door\":{\"hinge\":\"left\",\"swing\":\"in\"}},{\"id\":\"n1\",\"wallId\":\"w3\",\"type\":\"window\",\"offsetMm\":1200,\"widthMm\":1200,\"heightMm\":1200,\"sillMm\":900}]}", true, true, "Standard bedroom", null, new DateTimeOffset(new DateTime(2026, 12, 2, 0, 0, 0, 0, DateTimeKind.Unspecified), new TimeSpan(0, 0, 0, 0, 0)) },
                    { new Guid("0193a4f0-0000-7000-8000-000000000104"), new DateTimeOffset(new DateTime(2026, 12, 2, 0, 0, 0, 0, DateTimeKind.Unspecified), new TimeSpan(0, 0, 0, 0, 0)), "2.4 × 4.2 m with a door at one end and a window at the other.", "{\"schemaVersion\":1,\"source\":{\"provider\":\"manual\",\"providerVersion\":1},\"ceilingHeightMm\":2500,\"corners\":[{\"id\":\"c1\",\"x\":0,\"y\":0},{\"id\":\"c2\",\"x\":2400,\"y\":0},{\"id\":\"c3\",\"x\":2400,\"y\":4200},{\"id\":\"c4\",\"x\":0,\"y\":4200}],\"walls\":[{\"id\":\"w1\",\"from\":\"c1\",\"to\":\"c2\",\"thicknessMm\":100},{\"id\":\"w2\",\"from\":\"c2\",\"to\":\"c3\",\"thicknessMm\":100},{\"id\":\"w3\",\"from\":\"c3\",\"to\":\"c4\",\"thicknessMm\":100},{\"id\":\"w4\",\"from\":\"c4\",\"to\":\"c1\",\"thicknessMm\":100}],\"openings\":[{\"id\":\"d1\",\"wallId\":\"w1\",\"type\":\"door\",\"offsetMm\":790,\"widthMm\":820,\"heightMm\":2040,\"sillMm\":0,\"door\":{\"hinge\":\"left\",\"swing\":\"in\"}},{\"id\":\"n1\",\"wallId\":\"w3\",\"type\":\"window\",\"offsetMm\":600,\"widthMm\":1200,\"heightMm\":1000,\"sillMm\":1050}]}", true, true, "Galley kitchen", null, new DateTimeOffset(new DateTime(2026, 12, 2, 0, 0, 0, 0, DateTimeKind.Unspecified), new TimeSpan(0, 0, 0, 0, 0)) }
                });

            migrationBuilder.CreateIndex(
                name: "IX_CatalogueItems_Category_IsActive",
                table: "CatalogueItems",
                columns: new[] { "Category", "IsActive" });

            migrationBuilder.CreateIndex(
                name: "IX_CatalogueItems_Name",
                table: "CatalogueItems",
                column: "Name");

            migrationBuilder.CreateIndex(
                name: "IX_RoomTemplates_IsActive",
                table: "RoomTemplates",
                column: "IsActive");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "CatalogueItems");

            migrationBuilder.DropTable(
                name: "RoomTemplates");
        }
    }
}
