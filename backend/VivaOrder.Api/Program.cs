using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using StackExchange.Redis;

var builder = WebApplication.CreateBuilder(args);
var ordersConnection = builder.Configuration.GetConnectionString("Orders");
if (string.IsNullOrWhiteSpace(ordersConnection))
    throw new InvalidOperationException("Database connection is not configured. Set ConnectionStrings__Orders through the environment or a secret store.");
builder.Services.AddDbContext<OrderDb>(o => o.UseNpgsql(ordersConnection));
builder.Services.AddSingleton<IConnectionMultiplexer>(_ => ConnectionMultiplexer.Connect(builder.Configuration["Redis:Connection"] ?? "localhost:6379,abortConnect=false,connectTimeout=1500"));
builder.Services.AddCors(o => o.AddDefaultPolicy(p => p.WithOrigins(builder.Configuration["FrontendOrigin"] ?? "http://localhost:5173").AllowAnyHeader().AllowAnyMethod()));
builder.Services.AddProblemDetails();
var app = builder.Build();
app.UseExceptionHandler();
app.UseCors();
using (var scope = app.Services.CreateScope()) await scope.ServiceProvider.GetRequiredService<OrderDb>().Database.EnsureCreatedAsync();

app.MapGet("/health", () => Results.Ok(new { status = "ok" }));
app.MapPost("/api/orders", async (HttpRequest request, CreateOrder input, OrderDb db, IConnectionMultiplexer redis, ILogger<Program> log, CancellationToken ct) =>
{
    var key = request.Headers["Idempotency-Key"].ToString();
    if (!Guid.TryParse(key, out var parsedKey) || key.Length > 64) return Results.BadRequest(new { error = "A UUID Idempotency-Key header is required." });
    key = parsedKey.ToString("D"); // UUID casing/format variants must map to one database key.
    if (input.Quantity is < 1 or > 20 || input.ProductId != "shoe-001") return Results.BadRequest(new { error = "Choose the available shoe and quantity from 1 to 20." });
    var bodyHash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(input))));

    // Redis is a fast replay cache only. The unique DB key is the correctness boundary.
    try
    {
        var cached = await redis.GetDatabase().StringGetAsync("order:idem:" + key);
        if (cached.HasValue)
        {
            var saved = JsonSerializer.Deserialize<StoredResult>(cached.ToString());
            if (saved?.BodyHash != bodyHash) return Results.Conflict(new { error = "This key was already used for a different order." });
            return Results.Ok(saved.Order);
        }
    }
    catch (Exception ex) { log.LogWarning(ex, "Redis unavailable; using database idempotency record"); }

    var existing = await db.Idempotency.AsNoTracking().SingleOrDefaultAsync(x => x.Key == key, ct);
    if (existing is not null) return existing.BodyHash == bodyHash ? Results.Ok(await db.Orders.FindAsync([existing.OrderId], ct)) : Results.Conflict(new { error = "This key was already used for a different order." });

    var order = new Order(Guid.NewGuid(), input.ProductId, input.Quantity, input.Quantity * 79.99m, DateTimeOffset.UtcNow);
    var record = new IdempotencyRecord { Key = key, BodyHash = bodyHash, OrderId = order.Id };
    await using var tx = await db.Database.BeginTransactionAsync(ct);
    db.Orders.Add(order); db.Idempotency.Add(record);
    try
    {
        await db.SaveChangesAsync(ct); await tx.CommitAsync(ct);
    }
    catch (DbUpdateException)
    {
        // A concurrent insert with the same key blocks on PostgreSQL's unique constraint.
        // Once the other transaction commits, roll back and return its persisted order.
        await tx.RollbackAsync(ct);
        db.ChangeTracker.Clear();
        var winner = await db.Idempotency.AsNoTracking().SingleOrDefaultAsync(x => x.Key == key, ct);
        if (winner is null) throw;
        if (winner.BodyHash != bodyHash) return Results.Conflict(new { error = "This key was already used for a different order." });
        order = (await db.Orders.FindAsync([winner.OrderId], ct))!;
    }
    try { await redis.GetDatabase().StringSetAsync("order:idem:" + key, JsonSerializer.Serialize(new StoredResult(bodyHash, order)), TimeSpan.FromHours(24)); }
    catch (Exception ex) { log.LogWarning(ex, "Could not cache idempotency result in Redis"); }
    return Results.Ok(order);
});
app.Run();

record CreateOrder(string ProductId, int Quantity);
record Order(Guid Id, string ProductId, int Quantity, decimal Total, DateTimeOffset CreatedAt);
record StoredResult(string BodyHash, Order Order);
class IdempotencyRecord { public string Key { get; set; } = ""; public string BodyHash { get; set; } = ""; public Guid OrderId { get; set; } }
class OrderDb(DbContextOptions<OrderDb> options) : DbContext(options)
{
    public DbSet<Order> Orders => Set<Order>();
    public DbSet<IdempotencyRecord> Idempotency => Set<IdempotencyRecord>();
    protected override void OnModelCreating(ModelBuilder b)
    {
        b.Entity<Order>().HasKey(x => x.Id);
        b.Entity<IdempotencyRecord>().HasKey(x => x.Key);
        b.Entity<IdempotencyRecord>().HasIndex(x => x.OrderId).IsUnique();
        b.Entity<IdempotencyRecord>().Property(x => x.BodyHash).IsRequired();
    }
}
