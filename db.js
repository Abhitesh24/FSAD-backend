const mysql = require('mysql2/promise');
require('dotenv').config();

// Create a single connection pool to be used across the application
const pool = mysql.createPool({
  host: process.env.MYSQL_HOST || 'localhost',
  user: process.env.MYSQL_USER || 'ecoshare_user',
  password: process.env.MYSQL_PASSWORD || 'Eco@123Secure!',
  database: process.env.MYSQL_DATABASE || 'ecoshare',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0
});

// Test the connection at startup
pool.getConnection()
  .then(conn => {
    console.log("✅ MySQL Database Connected Successfully");
    conn.release();
  })
  .catch(err => {
    console.error("❌ MySQL Connection Failed:", err.message);
  });

// Export the pool directly (No getPool wrapper)
module.exports = pool;