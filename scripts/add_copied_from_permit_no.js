const mysql = require('mysql2/promise');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

async function migrate() {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: process.env.DB_PORT,
    user: process.env.DB_USER,
    password: process.env.DB_PASS,
    database: process.env.DB_NAME,
  });

  console.log('Connected to MySQL DB:', process.env.DB_NAME);

  const [columns] = await connection.query(
    "SHOW COLUMNS FROM `requests` LIKE 'copied_from_permit_no'"
  );

  if (columns.length === 0) {
    console.log('Adding copied_from_permit_no column to requests table...');
    await connection.query(
      'ALTER TABLE `requests` ADD COLUMN `copied_from_permit_no` VARCHAR(200) NULL AFTER `PermitNo`'
    );
    console.log('copied_from_permit_no column added successfully.');
  } else {
    console.log('copied_from_permit_no column already exists.');
  }

  await connection.end();
}

migrate().catch((err) => {
  console.error('Migration error:', err);
  process.exit(1);
});
