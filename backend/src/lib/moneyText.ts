const formatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

export const moneyText = (amount: number) => formatter.format(amount);
