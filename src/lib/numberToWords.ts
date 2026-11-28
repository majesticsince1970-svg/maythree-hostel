// Utility to convert INR number amounts into Indian English words
// e.g. 15500 -> "Rupees Fifteen Thousand Five Hundred Only"

const ONES = [
  '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
  'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
  'Seventeen', 'Eighteen', 'Nineteen'
]

const TENS = [
  '', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'
]

function convertTwoDigits(n: number): string {
  if (n < 20) return ONES[n]
  const ten = Math.floor(n / 10)
  const one = n % 10
  return (TENS[ten] + (one ? ' ' + ONES[one] : '')).trim()
}

function convertThreeDigits(n: number): string {
  const hundred = Math.floor(n / 100)
  const rest = n % 100
  let res = ''
  if (hundred) {
    res += ONES[hundred] + ' Hundred'
  }
  if (rest) {
    res += (res ? ' and ' : '') + convertTwoDigits(rest)
  }
  return res.trim()
}

function convertWhole(n: number): string {
  const crore = Math.floor(n / 10000000)
  n %= 10000000
  const lakh = Math.floor(n / 100000)
  n %= 100000
  const thousand = Math.floor(n / 1000)
  n %= 1000

  const parts: string[] = []
  // Crores can themselves run into lakhs of crores, so convert that part recursively
  if (crore) parts.push((crore > 999 ? convertWhole(crore) : convertThreeDigits(crore)) + ' Crore')
  if (lakh) parts.push(convertTwoDigits(lakh) + ' Lakh')
  if (thousand) parts.push(convertTwoDigits(thousand) + ' Thousand')
  if (n) parts.push(convertThreeDigits(n))
  return parts.join(' ').trim()
}

export function numberToWordsINR(amount: number): string {
  if (!Number.isFinite(amount)) return 'Rupees Zero Only'

  // Work in paise so 8000.50 reads "…and Fifty Paise" instead of rounding up a rupee
  const totalPaise = Math.round(Math.abs(amount) * 100)
  const rupees = Math.floor(totalPaise / 100)
  const paise = totalPaise % 100
  if (rupees === 0 && paise === 0) return 'Rupees Zero Only'

  const sign = amount < 0 ? 'Minus ' : ''
  const rupeeWords = rupees > 0 ? convertWhole(rupees) : 'Zero'
  const paiseWords = paise > 0 ? ` and ${convertTwoDigits(paise)} Paise` : ''
  return `${sign}Rupees ${rupeeWords}${paiseWords} Only`
}
