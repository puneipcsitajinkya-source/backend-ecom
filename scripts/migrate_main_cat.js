const mongoose = require('../node_modules/mongoose');
require('../node_modules/dotenv').config({ path: './.env' });

function getMainCategory(name) {
  const n = (name || '').toLowerCase();
  if (n.includes('fruit') || n.includes('veg') || n.includes('oil') || n.includes('atta') || n.includes('dal') || n.includes('rice') || n.includes('dairy') || n.includes('chicken') || n.includes('meat') || n.includes('fish')) {
    return { mainCategory: 'Grocery & Kitchen', mainCategoryIcon: '🥦' };
  }
  if (n.includes('drink') || n.includes('water') || n.includes('chip') || n.includes('namkin') || n.includes('cake') || n.includes('sweet') || n.includes('chocolate') || n.includes('cafe') || n.includes('biscuit') || n.includes('khari')) {
    return { mainCategory: 'Snacks & Drinks', mainCategoryIcon: '🍿' };
  }
  if (n.includes('hygiene') || n.includes('bath') || n.includes('body') || n.includes('buty') || n.includes('lifestyle')) {
    return { mainCategory: 'Beauty & Personal Care', mainCategoryIcon: '💄' };
  }
  if (n.includes('electronic')) {
    return { mainCategory: 'Electronics', mainCategoryIcon: '🎧' };
  }
  if (n.includes('gift') || n.includes('toy') || n.includes('jewel') || n.includes('baby') || n.includes('sport') || n.includes('pet') || n.includes('xerox') || n.includes('stationery')) {
    return { mainCategory: 'Gifting & Lifestyle', mainCategoryIcon: '🎁' };
  }
  return { mainCategory: 'Grocery & Kitchen', mainCategoryIcon: '🥦' };
}

async function run() {
  await mongoose.connect(process.env.MONGODB_URI);
  const col = mongoose.connection.db.collection('categories');
  const cats = await col.find({}).toArray();
  let updated = 0;
  for (const c of cats) {
    const meta = getMainCategory(c.name);
    await col.updateOne(
      { _id: c._id },
      { $set: { mainCategory: meta.mainCategory, mainCategoryIcon: meta.mainCategoryIcon } }
    );
    updated++;
  }
  console.log(`Successfully updated ${updated} categories with mainCategory and mainCategoryIcon!`);
  process.exit(0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

