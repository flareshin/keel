package com.shop;

public final class ReorderPolicy {
    private ReorderPolicy() {
    }

    public static int orderQuantity(int onHand, int targetLevel) {
        if (onHand >= targetLevel) {
            return 0;
        }
        return targetLevel - onHand;
    }
}
